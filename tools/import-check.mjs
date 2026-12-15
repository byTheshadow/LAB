#!/usr/bin/env node
/**
 * 「从图片导入参数」浏览器复核（2026-12-15）。
 *
 * 造一张带 NAI 风格 Comment 的 PNG，走真实 UI：拖进「查 PNG」→
 * ① 画师串入库；② 导入到跑图区（勾选挖掉外貌 tag）→ 断言新批次 seed/模型/占位符正确、不自动开始。
 *
 * 用法：
 *   node tools/serve.mjs
 *   chrome --headless=new --disable-gpu --no-first-run --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
 *   node tools/import-check.mjs [--port 9333] [--url http://127.0.0.1:8787/]
 */

import { deflateSync } from 'node:zlib';
import { crc32 } from '../js/image/crc32.js';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const url = arg('url', 'http://127.0.0.1:8787/');
const port = arg('port', '9333');
const origin = new URL(url).origin;

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, ok ? '' : `实际 ${JSON.stringify(actual)} / 期望 ${JSON.stringify(expected)}`);
  return ok;
}

/* ---------- 造 PNG ---------- */
function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(new Uint8Array(Buffer.concat([typeBuf, data]))), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}
function buildPng() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.from([0, 255, 0, 0, 255]); // filter 0 + RGBA
  const text = (keyword, value) =>
    chunk('tEXt', Buffer.concat([Buffer.from(`${keyword}\0`, 'latin1'), Buffer.from(value, 'utf8')]));
  const comment = JSON.stringify({
    prompt: 'artist:foo, artist:bar, 1girl, brown hair, blue eyes, red sky, very aesthetic, masterpiece, no text',
    uc: 'lowres, artistic error, bad hands',
    seed: 4242424242,
    steps: 23,
    scale: 7,
    sampler: 'k_euler_ancestral',
    cfg_rescale: 0.4,
    width: 832,
    height: 1216,
    n_samples: 1,
  });
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    text('Software', 'NovelAI'),
    text('Source', 'NovelAI Diffusion V5 Curated'),
    text('Comment', comment),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const PNG_B64 = buildPng().toString('base64');

/* ---------- 最小 CDP ---------- */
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
    ws.onerror = () => reject(new Error('ws fail'));
    ws.onopen = () =>
      resolve({
        send(method, params = {}, sessionId) {
          seq += 1;
          const id = seq;
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          return new Promise((res, rej) => pending.set(id, { res, rej, method }));
        },
        onEvent: (fn) => listeners.push(fn),
        close: () => ws.close(),
      });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const client = await connect(version.webSocketDebuggerUrl);
  const ctx = await client.send('Target.createBrowserContext', { disposeOnDetach: false });
  const target = await client.send('Target.createTarget', { url: 'about:blank', browserContextId: ctx.browserContextId });
  const { sessionId: session } = await client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });

  const jsErrors = [];
  client.onEvent((msg) => {
    if (msg.sessionId !== session) return;
    if (msg.method === 'Runtime.exceptionThrown') jsErrors.push(String(msg.params?.exceptionDetails?.exception?.description ?? '').split('\n')[0]);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') jsErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  });

  await client.send('Page.enable', {}, session);
  await client.send('Runtime.enable', {}, session);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, session);
  await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, session);
  await client.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try {
      localStorage.setItem('nai-studio:settings:v1', JSON.stringify({ apiBaseUrl: ${JSON.stringify(origin)}, proxyUrl: '', rememberKey: true, intervalPref: 'fixed', intervalSec: 1 }));
      localStorage.setItem('nai-studio:token', 'pst-test');
      localStorage.setItem('nai-studio:auto-queue-confirmed:v1', '1');
    } catch (e) {}`,
  }, session);

  async function evaluate(expression, { awaitPromise = false } = {}) {
    const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise, userGesture: true }, session);
    if (r.exceptionDetails) throw new Error(`页面执行失败：${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async function waitFor(expr, { timeout = 60000, label = expr } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if ((await evaluate(expr)) === true) return true;
      await sleep(300);
    }
    throw new Error(`等待超时：${label}`);
  }

  const injectFile = `(() => {
    const bytes = Uint8Array.from(atob('${PNG_B64}'), (c) => c.charCodeAt(0));
    const file = new File([bytes], 'import-test.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const drop = document.querySelector('.png-drop');
    if (!drop) return false;
    drop.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return true;
  })()`;

  await client.send('Page.navigate', { url }, session);
  await waitFor(`!!window.__nai?.state?.batch && !!document.querySelector('.tools')`, { label: '启动' });

  /* ① 打开查 PNG，拖入文件，看导入中心 */
  await evaluate(`[...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === '查 PNG').click(); true`);
  await waitFor(`Boolean(document.querySelector('.png-drop'))`, { label: '查 PNG 弹窗' });
  check('拖入 PNG 成功', await evaluate(injectFile));
  await waitFor(
    `[...document.querySelectorAll('.modal button')].some((b) => b.textContent.includes('导入到跑图区'))`,
    { label: '导入中心按钮出现' },
  );
  // 回归：原生 append(null) 会把 null 变成文本「null」出现在「原始 Comment JSON」上方。
  check(
    '查看器不出现裸 null 文本节点',
    await evaluate(`(() => {
      const modal = document.querySelector('.modal');
      const walker = document.createTreeWalker(modal, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue.trim() === 'null') return false;
      }
      return true;
    })()`),
  );
  const buttons = await evaluate(`
    [...document.querySelectorAll('.modal button')].map((b) => b.textContent.trim()).filter((t) => t.includes('导入') || t.includes('画师串入库'))
  `);
  check('画师串入库（识别到 2 个）', buttons.includes('画师串入库（2）'), JSON.stringify(buttons));
  check('导入到跑图区按钮在', buttons.includes('导入到跑图区'), JSON.stringify(buttons));

  /* ② 导入到跑图区：勾选挖掉 brown hair / blue eyes */
  await evaluate(`
    (() => {
      const btns = [...document.querySelectorAll('.modal button')];
      btns.find((b) => b.textContent.trim() === '导入到跑图区').click();
      return true;
    })()
  `);
  await waitFor(
    `[...document.querySelectorAll('.modal button')].some((b) => b.textContent.trim() === '导入（挖掉勾选）')`,
    { label: '导入预览弹窗' },
  );
  const previewChecked = await evaluate(`
    (() => {
      const backdrop = [...document.querySelectorAll('.modal-backdrop')].at(-1);
      const labels = [...backdrop.querySelectorAll('label.check')];
      const hit = (text) => labels.find((l) => l.querySelector('.mono')?.textContent === text);
      hit('brown hair')?.querySelector('input').click();
      hit('blue eyes')?.querySelector('input').click();
      const preview = backdrop.querySelector('.png-pre')?.textContent ?? '';
      return { preview };
    })()
  `);
  check('预览里出现了占位符【外貌】', previewChecked.preview.includes('【外貌】'), previewChecked.preview);

  await evaluate(`
    (() => {
      const backdrop = [...document.querySelectorAll('.modal-backdrop')].at(-1);
      [...backdrop.querySelectorAll('button')].find((b) => b.textContent.trim() === '导入（挖掉勾选）').click();
      return true;
    })()
  `);
  await waitFor(`window.__nai.state.batch?.name?.startsWith('导入 · seed 4242424242')`, { label: '切到新批次' });

  const imported = await evaluate(`
    (() => {
      const s = window.__nai.state;
      return {
        name: s.batch.name,
        model: s.batch.shared.model,
        seedMode: s.batch.shared.seedMode,
        seed: s.batch.shared.seed,
        qualityPresetId: s.batch.shared.qualityPresetId,
        ucPresetId: s.batch.shared.ucPresetId,
        prompt: s.batch.groups[0].prompt,
        negative: s.batch.groups[0].negative,
        running: s.engineRunning,
        selectedResultId: s.selectedResultId,
        modalLeft: document.querySelectorAll('.modal-backdrop').length,
      };
    })()
  `);
  eq('新批次模型按 Source 映射', imported.model, 'nai-diffusion-5-curated');
  eq('seed 锁定', { seedMode: imported.seedMode, seed: imported.seed }, { seedMode: 'fixed', seed: 4242424242 });
  eq('质量档 / UC 档 = none', { q: imported.qualityPresetId, u: imported.ucPresetId }, { q: 'none', u: 'none' });
  check('外貌 tag 被挖掉、换成占位符', imported.prompt.includes('【外貌】') && !imported.prompt.includes('brown hair') && !imported.prompt.includes('blue eyes'), imported.prompt);
  check('其余 tag 仍在（1girl / red sky）', imported.prompt.includes('1girl') && imported.prompt.includes('red sky'), imported.prompt);
  eq('负向原样带入', imported.negative, 'lowres, artistic error, bad hands');
  eq('不自动开始', imported.running, false);
  eq('查看器空态（新批次还没跑）', imported.selectedResultId, null);
  eq('导入后查看器关掉', imported.modalLeft, 0);

  /* ③ 画师串入库 */
  await evaluate(`[...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === '查 PNG').click(); true`);
  await waitFor(`Boolean(document.querySelector('.png-drop'))`, { label: '再开查 PNG' });
  await evaluate(injectFile);
  await waitFor(
    `[...document.querySelectorAll('.modal button')].some((b) => b.textContent.includes('画师串入库（2）'))`,
    { label: '画师串入库按钮' },
  );
  await evaluate(`
    (() => {
      [...document.querySelectorAll('.modal button')].find((b) => b.textContent.includes('画师串入库')).click();
      return true;
    })()
  `);
  await waitFor(
    `[...document.querySelectorAll('.modal button')].some((b) => b.textContent.trim() === '导入到画师串库')`,
    { label: '画师串勾选弹窗' },
  );
  await evaluate(`
    (() => {
      const backdrop = [...document.querySelectorAll('.modal-backdrop')].at(-1);
      [...backdrop.querySelectorAll('button')].find((b) => b.textContent.trim() === '导入到画师串库').click();
      return true;
    })()
  `);
  await waitFor(`window.__nai.state.library.artists.length >= 1`, { label: '画师串已入库' });

  const artist = await evaluate(`
    (() => {
      const list = window.__nai.state.library.artists;
      const item = list[list.length - 1];
      return item ? { name: item.name, text: item.text } : null;
    })()
  `);
  check('画师串入库：名字带「从 PNG 导入」', String(artist?.name ?? '').startsWith('从 PNG 导入'), artist?.name);
  eq('画师串入库：文本 = 两个画师 tag', artist?.text, 'artist:foo, artist:bar');

  if (ctx?.browserContextId) {
    try { await client.send('Target.disposeBrowserContext', { browserContextId: ctx.browserContextId }); } catch {}
  }
  client.close();

  if (jsErrors.length > 0) {
    check(`页面无 JS 报错（${jsErrors.length} 条）`, false, jsErrors.slice(0, 3).join(' | '));
  } else {
    check('页面无 JS 报错', true);
  }

  console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`\n检查失败：${error.message}`);
  process.exitCode = 2;
});
