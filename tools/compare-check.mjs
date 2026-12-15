#!/usr/bin/env node
/**
 * A/B 对比（§3.7 第 4 项）的浏览器复核（2026-12-15）。
 *
 * 往 state.results 注入 3 条合成结果（带小 PNG Blob），走真实 UI：
 * 工具条「A/B 对比」→ 弹窗并排两张 + 字段差异表 → 切换下拉 / 交换 A/B / 选同一张 → 关闭。
 *
 * 用法：
 *   node tools/serve.mjs
 *   chrome --headless=new --disable-gpu --no-first-run --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
 *   node tools/compare-check.mjs [--port 9333] [--url http://127.0.0.1:8787/]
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
      await sleep(300);
    }
    throw new Error(`等待超时：${label}`);
  }

  await client.send('Page.navigate', { url }, session);
  await waitFor(`!!window.__nai?.state?.batch && !!document.querySelector('.tools')`, { label: '启动' });

  /* ① 没有结果时按钮存在但禁用 */
  const before = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === 'A/B 对比');
    return { exists: Boolean(btn), disabled: btn?.disabled ?? null };
  })()`);
  check('工具条有「A/B 对比」按钮', before.exists === true);
  check('结果不足两张时按钮禁用', before.disabled === true);

  /* ② 注入 3 条合成结果 */
  const seeded = await evaluate(`(() => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'image/png' });
    const mk = (id, overrides) => ({
      id,
      batchId: 'b1',
      groupId: 'g1',
      taskId: 't_' + id,
      blob,
      mime: 'image/png',
      size: blob.size,
      width: 64,
      height: 64,
      seed: 0,
      sampIx: 0,
      sampleCount: 1,
      model: 'nai-diffusion-5-full',
      artistText: 'artist:a',
      artistSource: 'manual',
      promptRaw: '1girl, red sky',
      promptPrefix: 'global style',
      promptSubmitted: 'global style, artist:a, 1girl, red sky, very aesthetic',
      negative: 'lowres',
      params: { sampler: 'k_euler_ancestral', steps: 23, scale: 7 },
      qualityPresetId: 'standard',
      ucPresetId: 'heavy',
      modelMode: 'anime',
      correlationId: null,
      createdAt: 1000,
      ...overrides,
    });
    window.__nai.state.batches = [{ id: 'b1', name: '测试批次', groups: [{ id: 'g1' }] }];
    window.__nai.state.results = [
      mk('r3', {
        seed: 333,
        model: 'nai-diffusion-4-5-full',
        artistText: 'artist:b',
        params: { sampler: 'k_dpmpp_2m', steps: 30, scale: 5 },
        ucPresetId: 'light',
        createdAt: 3000,
      }),
      mk('r2', { seed: 222, createdAt: 2000 }),
      mk('r1', { seed: 111, createdAt: 1000 }),
    ];
    window.__nai.actions.selectResult('r1');
    return window.__nai.state.results.length;
  })()`);
  eq('注入 3 条结果', seeded, 3);

  const btnState = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === 'A/B 对比');
    return { disabled: btn?.disabled ?? null };
  })()`);
  check('有 3 条结果时按钮启用', btnState.disabled === false);

  /* ③ 打开弹窗：默认 A = 当前选中 r1，B = 同筛选池里的下一张 r2 */
  await evaluate(`(() => {
    [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === 'A/B 对比').click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.modal .ab-compare'))`, { label: 'A/B 对比弹窗打开' });

  const snap = `(() => ({
    title: document.querySelector('.modal h2')?.textContent ?? '',
    aValue: document.querySelector('select[aria-label="对比 A 结果"]')?.value ?? '',
    bValue: document.querySelector('select[aria-label="对比 B 结果"]')?.value ?? '',
    optionCount: document.querySelector('select[aria-label="对比 A 结果"]')?.options.length ?? 0,
    images: [...document.querySelectorAll('.ab-grid .ab-shot img')].map((img) => ({ alt: img.alt, blob: img.src.startsWith('blob:') })),
    summary: document.querySelector('.ab-summary')?.textContent ?? '',
    rowCount: document.querySelectorAll('.ab-rows .ab-row').length,
    diffRows: [...document.querySelectorAll('.ab-rows .ab-row.is-diff')].map((row) => row.querySelector('.ab-key')?.textContent ?? ''),
    keys: [...document.querySelectorAll('.ab-rows .ab-key')].map((el) => el.textContent),
    note: [...document.querySelectorAll('.ab-compare > .hint')].map((el) => el.textContent).join(' '),
  }))()`;

  const open = await evaluate(snap);
  eq('弹窗标题 = A/B 对比', open.title, 'A/B 对比');
  check('默认 A = r1（当前选中的 seed 111）', open.aValue === 'r1', open.aValue);
  check('默认 B = r2（同池下一张 seed 222）', open.bValue === 'r2', open.bValue);
  eq('两个下拉各有 3 个选项', open.optionCount, 3);
  eq('并排两张图（都走 blob URL）', open.images, [
    { alt: 'A 结果 seed 111', blob: true },
    { alt: 'B 结果 seed 222', blob: true },
  ]);
  eq('字段表 11 行', open.rowCount, 11);
  eq('r1 vs r2 只有 Seed 不同', open.diffRows, ['Seed']);
  check('摘要写明 1 项不同：Seed', open.summary.includes('有 1 项不同') && open.summary.includes('Seed'), open.summary);
  check('字段顺序含 正向/负向/画师串/模型/Seed/采样器/步数/引导', ['正向提示词', '负向提示词', '画师串', '全局正向词', '模型', 'Seed', '尺寸', '采样器', '步数', '引导 / scale', '质量 / UC 档'].every((key) => open.keys.includes(key)), JSON.stringify(open.keys));
  check('有「单张结果不能当风格定论」的提示', open.note.includes('单张结果的差异不能当成风格定论'), open.note);
  check('A/B 行标签与值都在', await evaluate(`(() => {
    const row = [...document.querySelectorAll('.ab-rows .ab-row')].find((r) => r.querySelector('.ab-key')?.textContent === 'Seed');
    return Boolean(row) && row.textContent.includes('111') && row.textContent.includes('222');
  })()`));

  /* ④ 交换 A/B */
  await evaluate(`(() => {
    [...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === '交换 A / B').click();
    return true;
  })()`);
  const swapped = await evaluate(snap);
  check('交换后下拉 A=r2 / B=r1', swapped.aValue === 'r2' && swapped.bValue === 'r1', JSON.stringify({ a: swapped.aValue, b: swapped.bValue }));
  eq('交换后图片标签跟着换', swapped.images.map((img) => img.alt), ['A 结果 seed 222', 'B 结果 seed 111']);
  eq('交换后差异仍是 Seed', swapped.diffRows, ['Seed']);

  /* ⑤ 把 B 换成 r3：模型 / 画师串 / seed / 采样器 / 步数 / 引导 / 质量 UC 共 7 项不同 */
  await evaluate(`(() => {
    const select = document.querySelector('select[aria-label="对比 B 结果"]');
    select.value = 'r3';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const diff3 = await evaluate(snap);
  eq('r2 vs r3 差异行（按字段顺序）', diff3.diffRows, [
    '画师串',
    '模型',
    'Seed',
    '采样器',
    '步数',
    '引导 / scale',
    '质量 / UC 档',
  ]);
  check('摘要写明 7 项不同并列出字段', diff3.summary.includes('有 7 项不同') && diff3.summary.includes('画师串') && diff3.summary.includes('采样器'), diff3.summary);
  eq('B 图换成 r3 的 seed 333', diff3.images.map((img) => img.alt), ['A 结果 seed 222', 'B 结果 seed 333']);

  /* ⑥ 选同一张：完全一致 */
  await evaluate(`(() => {
    const select = document.querySelector('select[aria-label="对比 B 结果"]');
    select.value = 'r2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const same = await evaluate(snap);
  eq('选同一张：没有差异行', same.diffRows, []);
  check('选同一张：摘要写完全一致', same.summary.includes('完全一致'), same.summary);

  /* ⑦ 关闭弹窗 */
  await evaluate(`(() => {
    [...document.querySelectorAll('.modal .actions button')].find((b) => b.textContent.trim() === '关闭').click();
    return true;
  })()`);
  await waitFor(`!document.querySelector('.modal .ab-compare')`, { label: '弹窗关闭' });
  check('关闭弹窗后无残留遮罩', await evaluate(`!document.querySelector('.modal-backdrop')`));

  /* ⑧ 删到只剩 1 条后按钮禁用 */
  await evaluate(`(async () => {
    await window.__nai.actions.deleteResult('r2');
    await window.__nai.actions.deleteResult('r3');
    return true;
  })()`, { awaitPromise: true });
  const afterDelete = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === 'A/B 对比');
    return { results: window.__nai.state.results.length, disabled: btn?.disabled ?? null };
  })()`);
  eq('删除后只剩 1 条结果', afterDelete.results, 1);
  check('只剩 1 条时按钮重新禁用', afterDelete.disabled === true);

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
