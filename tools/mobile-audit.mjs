#!/usr/bin/env node
/**
 * 移动端布局审计（§9.3 / §9.4 的自动化版本）。
 *
 * 为什么不用 `chrome --screenshot`：
 *   1. 截图说不出是哪个元素把页面撑破了，也拿不到 JS 报错；
 *   2. `--virtual-time-budget` 会把 IndexedDB 的异步饿死 —— 本应用 boot() 里
 *      `await openDb()` 永远不返回，`renderAll()` 就不会执行，截出来是空面板。
 *      所以这里用**真实时间**跑，并且显式等「页面真的有内容」再测量。
 *
 * 用法：
 *   1) 先起一个带调试端口的 Chrome（沙箱里需要完整权限，见启动包 §9.4）：
 *        Start-Process chrome '--headless=new','--disable-gpu','--no-first-run',
 *          '--remote-debugging-port=9222','--user-data-dir=<临时目录>','about:blank'
 *   2) node tools/mobile-audit.mjs [--url ...] [--port 9222] [--widths 360,390,768] [--out _shots_mobile]
 *
 * 连的是 **browser 目标**（/json/version），自己 Target.createTarget + 扁平会话，
 * 因为新版本 Chrome 的 /json/list 可能是空的。
 *
 * 退出码：有横向溢出 / JS 报错 / 页面没内容时为 1。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const url = arg('url', 'http://127.0.0.1:8787/');
const port = arg('port', '9222');
const widths = arg('widths', '360,390,768')
  .split(',')
  .map((n) => Number(n.trim()))
  .filter(Boolean);
const outDir = arg('out', '_shots_mobile');
const verbose = args.includes('--verbose');
const waitMs = Number(arg('wait', '20000'));

const PROBE = String.raw`(() => {
  const vw = window.innerWidth;
  const short = (value, n = 40) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > n ? text.slice(0, n) + '…' : text;
  };
  const path = (el) => {
    const parts = [];
    let node = el;
    for (let depth = 0; node && node !== document.body && depth < 4; depth += 1) {
      const cls = String(node.className || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
      parts.unshift(node.tagName.toLowerCase() + (cls ? '.' + cls : ''));
      node = node.parentElement;
    }
    return parts.join('>');
  };
  const overflowing = [];
  for (const el of document.querySelectorAll('body *')) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (r.right > vw + 1 || r.left < -1) {
      overflowing.push({
        sel: path(el),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        text: short(el.textContent),
      });
      if (overflowing.length >= 12) break;
    }
  }
  const smallTargets = [];
  const interactive = 'button, a[href], input, select, textarea, [role="button"], [tabindex="0"]';
  for (const el of document.querySelectorAll(interactive)) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    if (el.type === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (r.width < 40 || r.height < 40) {
      smallTargets.push({
        sel: path(el),
        w: Math.round(r.width),
        h: Math.round(r.height),
        label: short(el.getAttribute('aria-label') || el.textContent || el.name || el.type),
      });
    }
    if (smallTargets.length >= 14) break;
  }
  const app = document.getElementById('app');
  return {
    viewport: { w: vw, h: window.innerHeight },
    doc: { scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight },
    textLength: document.body.innerText.trim().length,
    app: app ? { kids: app.children.length, textLen: app.innerText.trim().length } : null,
    stageKids: [...document.querySelectorAll('.stage > *')].map((el) => ({
      cls: String(el.className || '').split(/\s+/).slice(0, 2).join('.'),
      h: Math.round(el.getBoundingClientRect().height),
      text: short(el.innerText),
    })),
    hasHOverflow: document.documentElement.scrollWidth > vw + 1,
    overflowing,
    smallTargets,
  };
})()`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;
    const listeners = [];

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method) for (const fn of listeners) fn(msg);
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      if (msg.error) slot.rej(new Error(`${msg.error.message} (${slot.method})`));
      else slot.res(msg.result);
    };
    ws.onerror = () => reject(new Error('WebSocket 连接失败'));
    ws.onopen = () =>
      resolve({
        send(method, params = {}, sessionId) {
          seq += 1;
          const id = seq;
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          return new Promise((res, rej) => pending.set(id, { res, rej, method }));
        },
        onEvent(fn) {
          listeners.push(fn);
        },
        close: () => ws.close(),
      });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const client = await connect(version.webSocketDebuggerUrl);

  const created = await client.send('Target.createTarget', { url: 'about:blank' });
  const attached = await client.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
  const session = attached.sessionId;

  const errors = [];
  client.onEvent((msg) => {
    if (msg.sessionId !== session) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(String(msg.params?.exceptionDetails?.exception?.description ?? '未知异常').split('\n')[0]);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });

  await client.send('Page.enable', {}, session);
  await client.send('Runtime.enable', {}, session);
  await mkdir(outDir, { recursive: true });

  const report = [];
  for (const width of widths) {
    errors.length = 0;
    await client.send(
      'Emulation.setDeviceMetricsOverride',
      { width, height: 844, deviceScaleFactor: 2, mobile: true },
      session,
    );
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, session);
    if (verbose) console.log(`[${width}] 导航…`);
    await client.send('Page.navigate', { url }, session);

    // 真实时间等「页面有内容」：本案 boot() 要等 IndexedDB，不能靠定时猜。
    const deadline = Date.now() + waitMs;
    let ready = false;
    while (Date.now() < deadline) {
      await sleep(500);
      const probe = await client.send(
        'Runtime.evaluate',
        { expression: `document.body.innerText.trim().length > 0 && !!document.querySelector('.stage')`, returnByValue: true },
        session,
      );
      if (probe.result?.value === true) {
        ready = true;
        break;
      }
    }
    if (verbose) console.log(`[${width}] 就绪=${ready}`);

    const probe = await client.send('Runtime.evaluate', { expression: PROBE, returnByValue: true }, session);
    const shot = await client.send('Page.captureScreenshot', { format: 'png' }, session);
    const file = join(outDir, `m${width}.png`);
    await writeFile(file, Buffer.from(shot.data, 'base64'));

    report.push({ width, ready, file, ...(probe.result?.value ?? {}), jsErrors: [...errors] });
  }

  client.close();

  let failed = false;
  for (const item of report) {
    const vw = item.viewport?.w ?? item.width;
    console.log(`\n=== ${item.width}px → ${item.file} ===`);
    if (!item.ready) {
      failed = true;
      console.log('✗ 等了很久页面仍然没有内容（boot 没跑完）');
    }
    console.log(`正文 ${item.textLength} 字 · #app 文本 ${item.app?.textLen ?? '?'} 字`);
    for (const kid of item.stageKids ?? []) {
      console.log(`   舞台子项 ${kid.cls || '(无 class)'} 高 ${kid.h}px  "${kid.text}"`);
    }
    if (item.jsErrors?.length) {
      failed = true;
      console.log(`✗ JS 报错 ${item.jsErrors.length} 条：`);
      for (const line of item.jsErrors.slice(0, 5)) console.log(`   ${line}`);
    }
    if (item.hasHOverflow) {
      failed = true;
      console.log(`✗ 横向溢出：scrollWidth ${item.doc?.scrollWidth} > ${vw}`);
      for (const el of item.overflowing) {
        console.log(`   ${el.sel}  left=${el.left} right=${el.right} w=${el.width}  "${el.text}"`);
      }
    } else {
      console.log('✓ 无横向溢出');
    }
    if (item.smallTargets?.length) {
      console.log(`! 小于 40×40 的可点元素 ${item.smallTargets.length} 个（前 6）：`);
      for (const el of item.smallTargets.slice(0, 6)) console.log(`   ${el.sel}  ${el.w}×${el.h}  "${el.label}"`);
    }
  }
  console.log('');
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(`审计失败：${error.message}`);
  process.exitCode = 2;
});
