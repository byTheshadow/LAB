#!/usr/bin/env node
/**
 * 移动端布局审计（§9.3 / §9.4 的自动化版本）。
 *
 * 为什么不用 `chrome --screenshot`：截图只能"看"，说不出是哪个元素把页面撑破了，
 * 也拿不到 JS 报错。这里用 CDP 精确设设备尺寸，再把布局测量与截图一次拿回来。
 *
 * 用法：
 *   1) 先起一个带调试端口的 Chrome（沙箱里需要完整权限，见启动包 §9.4）：
 *        Start-Process chrome '--headless=new','--disable-gpu',
 *          '--remote-debugging-port=9222','--user-data-dir=F:\tmp\cdp','about:blank'
 *   2) node tools/mobile-audit.mjs [--url http://127.0.0.1:8787/] [--port 9222]
 *                                  [--widths 390,768] [--out _shots_mobile]
 *
 * 退出码：有横向溢出 / JS 报错时为 1，方便 CI 或手工脚本判断。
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
const widths = arg('widths', '360,390,768').split(',').map((n) => Number(n.trim())).filter(Boolean);
const outDir = arg('out', '_shots_mobile');

const PROBE = String.raw`(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const short = (value, n = 48) => {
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
  const all = [...document.querySelectorAll('body *')];
  const overflowing = [];
  for (const el of all) {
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
  const interactive = 'button, a[href], input, select, textarea, [role="button"], [tabindex="0"]';
  const smallTargets = [];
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
  const panels = [...document.querySelectorAll('.panel, .batch-panel, .center-panel, .params-panel')].map((el) => ({
    sel: path(el),
    w: Math.round(el.getBoundingClientRect().width),
    h: Math.round(el.getBoundingClientRect().height),
  }));
  return {
    viewport: { w: vw, h: vh },
    doc: { scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight },
    bodyChildren: document.body.children.length,
    textLength: document.body.innerText.trim().length,
    hasHOverflow: document.documentElement.scrollWidth > vw + 1,
    overflowing,
    smallTargets,
    panels,
  };
})()`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;
    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          seq += 1;
          const id = seq;
          ws.send(JSON.stringify({ id, method, params }));
          return new Promise((res, rej) => pending.set(id, { res, rej }));
        },
        onEvent(handler) {
          ws.addEventListener('message', (event) => {
            const msg = JSON.parse(event.data);
            if (msg.method) handler(msg);
          });
        },
        close: () => ws.close(),
      });
    ws.onerror = (error) => reject(new Error(`连接 CDP 失败：${error?.message ?? error}`));
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      if (msg.error) slot.rej(new Error(msg.error.message));
      else slot.res(msg.result);
    };
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((item) => item.type === 'page');
  if (!page) throw new Error('没有可用的 page target，Chrome 起来了吗？');

  const client = await connect(page.webSocketDebuggerUrl);
  const errors = [];
  client.onEvent((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params?.exceptionDetails?.exception?.description ?? '未知异常');
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });

  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await mkdir(outDir, { recursive: true });

  const report = [];
  for (const width of widths) {
    errors.length = 0;
    if (args.includes('--verbose')) console.log(`[${width}] 设置设备尺寸…`);
    await client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    if (args.includes('--verbose')) console.log(`[${width}] 导航 ${url} …`);
    await client.send('Page.navigate', { url });
    await sleep(2200);

    if (args.includes('--verbose')) console.log(`[${width}] 测量布局…`);
    const probe = await client.send('Runtime.evaluate', {
      expression: PROBE,
      returnByValue: true,
      awaitPromise: true,
    });
    if (args.includes('--verbose')) console.log(`[${width}] 截图…`);
    const shot = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const file = join(outDir, `m${width}.png`);
    await writeFile(file, Buffer.from(shot.data, 'base64'));

    report.push({ width, file, ...(probe.result?.value ?? {}), jsErrors: [...errors] });
  }

  client.close();

  let failed = false;
  for (const item of report) {
    const vp = item.viewport ?? { w: item.width, h: 844 };
    console.log(`\n=== ${item.width}px（viewport ${vp.w}×${vp.h}）→ ${item.file} ===`);
    console.log(`正文长度 ${item.textLength} · body 子节点 ${item.bodyChildren}`);
    if (item.jsErrors?.length) {
      failed = true;
      console.log(`✗ JS 报错 ${item.jsErrors.length} 条：`);
      for (const line of item.jsErrors.slice(0, 5)) console.log(`   ${line.split('\n')[0]}`);
    }
    if (item.hasHOverflow) {
      failed = true;
      console.log(`✗ 横向溢出：scrollWidth ${item.doc?.scrollWidth} > ${vp.w}`);
      for (const el of item.overflowing) {
        console.log(`   ${el.sel}  left=${el.left} right=${el.right} w=${el.width}  "${el.text}"`);
      }
    } else {
      console.log('✓ 无横向溢出');
    }
    if (item.smallTargets?.length) {
      console.log(`! 小于 40×40 的可点元素 ${item.smallTargets.length} 个（前 6）：`);
      for (const el of item.smallTargets.slice(0, 6)) {
        console.log(`   ${el.sel}  ${el.w}×${el.h}  "${el.label}"`);
      }
    }
    if (item.panels?.length) {
      console.log(`面板宽度：${item.panels.map((p) => `${p.sel.split('>').pop()}=${p.w}`).join(' · ')}`);
    }
  }
  console.log('');
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(`审计失败：${error.message}`);
  process.exitCode = 2;
});
