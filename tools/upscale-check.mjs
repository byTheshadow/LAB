#!/usr/bin/env node
/**
 * 独立放大（upscale，§3.7 官方能力）的浏览器复核（2026-12-15）。
 *
 * 用 mock 服务（真在浏览器里发 POST /ai/upscale）走真实 UI：
 * 注入 1×1 PNG 结果 → 回查 → AI 放大 4× → 确认 → 新结果落库（4×4）/ 原图不变
 * → 派生结果回查不含复跑动作 → 402 错误提示 → 队列运行中按钮禁用。
 *
 * 用法：
 *   node tools/serve.mjs
 *   chrome --headless=new --disable-gpu --no-first-run --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
 *   node tools/upscale-check.mjs [--port 9333] [--url http://127.0.0.1:8787/]
 */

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
  const target = await client.send('Target.createTarget', {
    url: 'about:blank',
    browserContextId: ctx.browserContextId,
  });
  const { sessionId: session } = await client.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: true,
  });

  const jsErrors = [];
  client.onEvent((msg) => {
    if (msg.sessionId !== session) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      jsErrors.push(String(msg.params?.exceptionDetails?.exception?.description ?? '').split('\n')[0]);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      jsErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });

  await client.send('Page.enable', {}, session);
  await client.send('Runtime.enable', {}, session);
  await client.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
    session,
  );
  await client.send(
    'Emulation.setEmulatedMedia',
    { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] },
    session,
  );
  await client.send(
    'Page.addScriptToEvaluateOnNewDocument',
    {
      source: `try {
        localStorage.setItem('nai-studio:settings:v1', JSON.stringify({ apiBaseUrl: ${JSON.stringify(origin)}, proxyUrl: '', rememberKey: true, intervalPref: 'fixed', intervalSec: 1 }));
        localStorage.setItem('nai-studio:token', 'pst-test');
        localStorage.setItem('nai-studio:auto-queue-confirmed:v1', '1');
      } catch (e) {}`,
    },
    session,
  );

  async function evaluate(expression, { awaitPromise = false } = {}) {
    const r = await client.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise, userGesture: true },
      session,
    );
    if (r.exceptionDetails) {
      throw new Error(`页面执行失败：${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    }
    return r.result?.value;
  }
  async function waitFor(expr, { timeout = 60000, label = expr } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if ((await evaluate(expr)) === true) return true;
      await sleep(250);
    }
    throw new Error(`等待超时：${label}`);
  }
  async function openDetail() {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === '回查');
      if (!button) throw new Error('没有回查按钮');
      button.click();
      return true;
    })()`);
    await waitFor(`[...document.querySelectorAll('.modal h2')].some((h) => h.textContent === '结果回查')`, {
      label: '回查弹窗',
    });
  }
  const detailSnap = `(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    if (!modal) return null;
    return {
      kv: [...modal.querySelectorAll('.kv dt')].map((el) => el.textContent),
      kvText: modal.querySelector('.kv')?.textContent ?? '',
      buttons: [...modal.querySelectorAll('.actions button')].map((b) => ({
        text: b.textContent.trim(),
        disabled: b.disabled,
        title: b.title,
      })),
      noteText: modal.textContent,
    };
  })()`;

  await client.send('Page.navigate', { url }, session);
  await waitFor(`!!window.__nai?.state?.batch && !!document.querySelector('.tools')`, { label: '启动' });

  /* ① 注入一条 1×1 PNG 结果 */
  await evaluate(`(() => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'image/png' });
    const source = {
      id: 'src1', batchId: 'b1', groupId: 'g1', taskId: 't1', blob, mime: 'image/png', size: blob.size,
      width: 1, height: 1, seed: 123456, sampIx: 0, sampleCount: 1, model: 'nai-diffusion-5-full',
      artistText: 'artist:a', artistSource: 'manual', promptRaw: '1girl, red sky', promptPrefix: 'global',
      promptSubmitted: 'global, 1girl, red sky', negative: 'lowres',
      params: { sampler: 'k_euler_ancestral', steps: 23, scale: 7 },
      qualityPresetId: 'standard', ucPresetId: 'heavy', modelMode: 'anime', correlationId: null,
      createdAt: Date.now(),
    };
    window.__nai.state.batches = [{ id: 'b1', name: '测试批次', groups: [{ id: 'g1' }] }];
    window.__nai.state.results = [source];
    window.__nai.actions.selectResult('src1');
    return true;
  })()`);
  await waitFor(`document.querySelectorAll('.filmstrip .film').length === 1`, { label: '源结果入胶片' });

  /* ② 回查：有 AI 放大按钮，原图有复制/复跑 */
  await openDetail();
  const srcDetail = await evaluate(detailSnap);
  check('回查弹窗有「AI 放大 4×」且可用', (() => {
    const btn = srcDetail?.buttons.find((b) => b.text === 'AI 放大 4×');
    return Boolean(btn) && btn.disabled === false;
  })(), JSON.stringify(srcDetail?.buttons));
  check('源结果仍有「复制为新任务 / 按快照复跑」', srcDetail.buttons.some((b) => b.text === '复制为新任务') && srcDetail.buttons.some((b) => b.text === '按快照复跑'));

  /* ③ 点放大 → 确认弹窗（含费用提示，不显示金额） */
  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === 'AI 放大 4×').click();
    return true;
  })()`);
  await waitFor(`[...document.querySelectorAll('.modal h2')].some((h) => h.textContent === 'AI 放大 4×？')`, {
    label: '放大确认弹窗',
  });
  const confirmText = await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    return modal?.textContent ?? '';
  })()`);
  check('确认弹窗说明端点 / V5 Curated / 4×', confirmText.includes('/ai/upscale') && confirmText.includes('V5 Curated') && confirmText.includes('4×'));
  check('确认弹窗写「可能消耗 Anlas」与 402', confirmText.includes('可能消耗 Anlas') && confirmText.includes('402'));
  check('确认弹窗不显示 Anlas 金额', !/Anlas\s*[:：]?\s*\d/.test(confirmText), confirmText);
  check('确认弹窗说明不覆盖原图', confirmText.includes('原图与记录不会被覆盖'));

  /* ④ 确认：真实 POST /ai/upscale（mock），新结果是 4×，原图不变 */
  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === '开始放大').click();
    return true;
  })()`);
  await waitFor(`window.__nai.state.results.length === 2 && document.querySelectorAll('.modal').length === 0`, {
    label: '放大完成，新结果落库且弹窗关闭',
  });
  const up = await evaluate(`(() => {
    const list = window.__nai.state.results;
    const target = list.find((item) => item.upscaledFrom === 'src1') ?? null;
    const source = list.find((item) => item.id === 'src1') ?? null;
    return {
      count: list.length,
      selected: window.__nai.state.selectedResultId,
      target: target && {
        id: target.id, width: target.width, height: target.height, mime: target.mime,
        upscale: target.upscale, promptRaw: target.promptRaw, seed: target.seed, size: target.size,
      },
      source: source && { width: source.width, height: source.height, upscaledFrom: source.upscaledFrom ?? null, size: source.size },
      chips: [...document.querySelectorAll('.viewer .frame-chips .chip-float')].map((el) => el.textContent),
      meta: document.querySelector('.meta')?.textContent ?? '',
      films: [...document.querySelectorAll('.filmstrip .film')].map((b) => b.getAttribute('aria-label')),
    };
  })()`);
  eq('结果从 1 条变 2 条', up.count, 2);
  check('放大结果字段：4×4、PNG、来源与常量', Boolean(up.target) && up.target.width === 4 && up.target.height === 4 && up.target.mime === 'image/png' && up.target.upscale?.model === 'nai-diffusion-5-curated' && up.target.upscale?.factor === 4 && up.target.upscale?.declaredBlurSigma === 0, JSON.stringify(up.target));
  check('放大结果继承源 prompt / seed', up.target?.promptRaw === '1girl, red sky' && up.target?.seed === 123456, JSON.stringify(up.target));
  check('查看器选中新结果', Boolean(up.selected) && up.selected === up.target?.id, `${up.selected} / ${up.target?.id}`);
  check('原图仍是 1×1 且未被标记', up.source?.width === 1 && up.source?.height === 1 && up.source?.upscaledFrom === null, JSON.stringify(up.source));
  check('查看器 chip 写「放大 4×」', up.chips.includes('放大 4×'), JSON.stringify(up.chips));
  check('meta 写「放大 4×」', up.meta.includes('放大 4×'), up.meta);
  check('胶片标签标注放大', up.films.includes('查看结果 seed 123456（放大）'), JSON.stringify(up.films));

  /* ⑤ 派生结果回查：有放大来源，不提供复跑/复制/再放大 */
  await openDetail();
  const upDetail = await evaluate(detailSnap);
  check('派生结果回查有「放大来源」', upDetail.kv.includes('放大来源') && upDetail.kvText.includes('nai-diffusion-5-curated'), JSON.stringify(upDetail.kv));
  check('派生结果回查说明是派生图', upDetail.kvText.includes('派生图'));
  check('派生结果不再提供 AI 放大 / 复制 / 复跑', !upDetail.buttons.some((b) => b.text === 'AI 放大 4×') && !upDetail.buttons.some((b) => b.text === '复制为新任务') && !upDetail.buttons.some((b) => b.text === '按快照复跑'), JSON.stringify(upDetail.buttons));
  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === '关闭').click();
    return true;
  })()`);
  await waitFor(`!document.querySelector('.modal')`, { label: '关闭派生结果回查' });

  /* ⑥ 402：切代理失败注入，回查源结果再放大，错误显示在弹窗 */
  await evaluate(`window.__nai.actions.saveSettings({ apiBaseUrl: 'https://image.novelai.net', proxyUrl: ${JSON.stringify(`${origin}/proxy?fail=402&url={url}`)} }); window.__nai.actions.selectResult('src1'); true`);
  await openDetail();
  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === 'AI 放大 4×').click();
    return true;
  })()`);
  await waitFor(`[...document.querySelectorAll('.modal h2')].some((h) => h.textContent === 'AI 放大 4×？')`, { label: '402 确认弹窗' });
  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === '开始放大').click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.modal .error-text'))`, { label: '402 错误显示' });
  const err = await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    const btn = [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === 'AI 放大 4×');
    return {
      text: modal.querySelector('.error-text')?.textContent ?? '',
      results: window.__nai.state.results.length,
      button: btn ? { text: btn.textContent.trim(), disabled: btn.disabled } : null,
    };
  })()`);
  check('402 错误显示在回查弹窗', err.text.includes('402') && err.text.includes('订阅或 Anlas 不足'), err.text);
  check('402 不产生新结果、按钮恢复可点', err.results === 2 && err.button?.text === 'AI 放大 4×' && err.button?.disabled === false, JSON.stringify(err));

  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === '关闭').click();
    window.__nai.actions.saveSettings({ apiBaseUrl: ${JSON.stringify(origin)}, proxyUrl: '' });
    return true;
  })()`);
  await waitFor(`!document.querySelector('.modal')`, { label: '关闭 402 回查' });

  /* ⑦ 队列运行中：放大按钮禁用（同一时间 1 个请求在途） */
  await evaluate(`window.__nai.state.engineRunning = true; window.__nai.actions.selectResult('src1'); true`);
  await openDetail();
  const busyDetail = await evaluate(detailSnap);
  const busyBtn = busyDetail.buttons.find((b) => b.text === 'AI 放大 4×');
  check('队列运行中放大按钮禁用且提示原因', Boolean(busyBtn) && busyBtn.disabled === true && busyBtn.title.includes('队列运行中'), JSON.stringify(busyBtn));
  await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.modal')].at(-1);
    [...modal.querySelectorAll('.actions button')].find((b) => b.textContent.trim() === '关闭').click();
    window.__nai.state.engineRunning = false;
    return true;
  })()`);

  if (ctx?.browserContextId) {
    try {
      await client.send('Target.disposeBrowserContext', { browserContextId: ctx.browserContextId });
    } catch {}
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
