#!/usr/bin/env node
/**
 * 结果筛选 / 搜索（§3.7 第 3 项）的浏览器复核（2026-12-15）。
 *
 * 直接往 state.results 里注入 5 条合成结果（带小 PNG Blob），走真实 UI：
 * 组 / 模型 / seed 搜索 / 日期过滤 → 胶片、查看器、上一张下一张、钉住对齐、空态、清除、删除后过期筛选项回收。
 *
 * 用法：
 *   node tools/serve.mjs
 *   chrome --headless=new --disable-gpu --no-first-run --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
 *   node tools/results-filter-check.mjs [--port 9333] [--url http://127.0.0.1:8787/]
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
  await waitFor(`!!window.__nai?.state?.batch && !!document.querySelector('.result-filters')`, {
    label: '启动 + 筛选栏存在',
  });

  /* ---------- 页面小工具表达式 ---------- */
  const snap = `(() => ({
    count: document.querySelector('.result-filter-count')?.textContent ?? '',
    hidden: document.querySelector('.result-filters')?.hidden,
    films: [...document.querySelectorAll('.filmstrip .film')].map((b) => b.getAttribute('aria-label')),
    filmEmpty: document.querySelector('.filmstrip .film-empty')?.textContent ?? '',
    viewerAlt: document.querySelector('.viewer .frame img')?.getAttribute('alt') ?? '',
    viewerEmptyStrong: document.querySelector('.viewer-empty strong')?.textContent ?? '',
    meta: document.querySelector('.meta')?.textContent ?? '',
    follow: window.__nai.state.viewerFollow,
    selected: window.__nai.state.selectedResultId,
    group: document.querySelector('select[aria-label="按组筛选"]')?.value,
    model: document.querySelector('select[aria-label="按模型筛选"]')?.value,
    date: document.querySelector('select[aria-label="按日期筛选"]')?.value,
    query: document.querySelector('.result-search')?.value,
    clearDisabled: [...document.querySelectorAll('.result-filters button')].find((b) => b.textContent.trim() === '清除筛选')?.disabled,
  }))()`;

  async function selectFilter(label, value) {
    await evaluate(`(() => {
      const select = document.querySelector('select[aria-label=${JSON.stringify(label)}]');
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
  }
  async function search(value) {
    await evaluate(`(() => {
      const input = document.querySelector('.result-search');
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  }
  async function clearFilters() {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('.result-filters button')].find((b) => b.textContent.trim() === '清除筛选');
      button.click();
      return true;
    })()`);
  }
  async function clickTool(label) {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim().includes(${JSON.stringify(label)}));
      if (!button) throw new Error('找不到工具按钮：' + ${JSON.stringify(label)});
      button.click();
      return true;
    })()`);
  }

  /* ① 没有结果时筛选栏隐藏 */
  const before = await evaluate(snap);
  check('没有结果时筛选栏隐藏', before.hidden === true);
  check('没有结果时胶片给空提示', before.filmEmpty.includes('结果会按完成顺序排在这里'), before.filmEmpty);

  /* ② 注入 5 条合成结果（带 1×1 PNG Blob） */
  const seeded = await evaluate(`(() => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'image/png' });
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const t0 = today.getTime();
    const DAY = 86400000;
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
      artistText: '',
      artistSource: 'none',
      promptRaw: '',
      promptPrefix: '',
      promptSubmitted: '',
      negative: '',
      params: {},
      qualityPresetId: 'standard',
      ucPresetId: 'heavy',
      modelMode: 'anime',
      correlationId: null,
      createdAt: t0,
      ...overrides,
    });
    window.__nai.state.batches = [
      { id: 'b1', name: '测试批次', groups: [{ id: 'g1' }, { id: 'g2' }] },
      { id: 'b2', name: '第二个批次', groups: [{ id: 'g3' }] },
    ];
    window.__nai.state.results = [
      mk('r2', { seed: 202, groupId: 'g2', model: 'nai-diffusion-4-5-full', promptRaw: 'cat, blue eyes', createdAt: t0 + 2000 }),
      mk('r1', { seed: 101, promptRaw: '1girl, red sky', negative: 'lowres', artistText: 'artist:a', promptPrefix: 'global', createdAt: t0 + 1000 }),
      mk('r3', { seed: 303, promptRaw: 'landscape, red sky', createdAt: t0 - 2 * DAY }),
      mk('r5', { seed: 505, batchId: 'b2', groupId: 'g3', promptRaw: '1girl, red eyes', createdAt: t0 - 10 * DAY }),
      mk('r4', { seed: 404, batchId: 'b2', groupId: 'g3', model: 'nai-diffusion-4-5-full', promptRaw: '1girl, blue dress', createdAt: t0 - 40 * DAY }),
    ];
    window.__nai.actions.selectResult('r2');
    return { count: window.__nai.state.results.length };
  })()`);
  eq('注入 5 条结果', seeded.count, 5);

  const s0 = await evaluate(snap);
  check('有结果后筛选栏出现', s0.hidden === false);
  eq('未筛选计数 = 共 5 张', s0.count, '共 5 张');
  eq('未筛选胶片 5 张（最新在前）', s0.films, [
    '查看结果 seed 202',
    '查看结果 seed 101',
    '查看结果 seed 303',
    '查看结果 seed 505',
    '查看结果 seed 404',
  ]);
  eq('默认查看器显示最新一张', s0.viewerAlt, 'seed 202');

  const options = await evaluate(`(() => ({
    groups: [...document.querySelectorAll('select[aria-label="按组筛选"] option')].map((o) => ({ value: o.value, label: o.textContent })),
    models: [...document.querySelectorAll('select[aria-label="按模型筛选"] option')].map((o) => o.value),
    dates: [...document.querySelectorAll('select[aria-label="按日期筛选"] option')].map((o) => o.value),
  }))()`);
  eq('组选项带批次名 + 字母组', options.groups, [
    { value: 'all', label: '全部组' },
    { value: 'b1::g2', label: '测试批次 · B 组' },
    { value: 'b1::g1', label: '测试批次 · A 组' },
    { value: 'b2::g3', label: '第二个批次 · A 组' },
  ]);
  eq('模型选项来自结果，未筛选在前', options.models, ['all', 'nai-diffusion-4-5-full', 'nai-diffusion-5-full']);
  eq('日期选项四档', options.dates, ['all', 'today', '7d', '30d']);

  /* ③ 按组筛选：钉住的 r2 被筛掉 → 自动改钉到筛选里最新的一张（r1） */
  await selectFilter('按组筛选', 'b1::g1');
  const g1 = await evaluate(snap);
  eq('按组：胶片只剩该组两张', g1.films, ['查看结果 seed 101', '查看结果 seed 303']);
  eq('按组：计数 2 / 5', g1.count, '筛选中 · 2 / 5 张');
  check('按组：钉住状态改钉到 r1（seed 101）', g1.follow === 'pinned' && g1.selected === 'r1' && g1.viewerAlt === 'seed 101', JSON.stringify({ follow: g1.follow, selected: g1.selected, alt: g1.viewerAlt }));

  await clickTool('下一张');
  const next = await evaluate(snap);
  eq('上一张/下一张只在筛选结果里走（下一张 → seed 303）', next.viewerAlt, 'seed 303');
  await clickTool('上一张');
  eq('再上一张回到 seed 101', (await evaluate(snap)).viewerAlt, 'seed 101');

  /* ④ 清除筛选 */
  await clearFilters();
  const cleared = await evaluate(snap);
  eq('清除筛选：胶片回到 5 张', cleared.films.length, 5);
  eq('清除筛选：计数回到共 5 张', cleared.count, '共 5 张');
  check('清除筛选：下拉与搜索框复位、按钮禁用', cleared.group === 'all' && cleared.model === 'all' && cleared.date === 'all' && cleared.query === '' && cleared.clearDisabled === true, JSON.stringify({ g: cleared.group, m: cleared.model, d: cleared.date, q: cleared.query, dis: cleared.clearDisabled }));

  /* ⑤ 模型 + 组 + 搜索叠加 */
  await selectFilter('按模型筛选', 'nai-diffusion-4-5-full');
  const m45 = await evaluate(snap);
  eq('按模型：胶片为 seed 202 / 404', m45.films, ['查看结果 seed 202', '查看结果 seed 404']);
  eq('按模型：计数 2 / 5', m45.count, '筛选中 · 2 / 5 张');

  await selectFilter('按组筛选', 'b2::g3');
  const combo = await evaluate(snap);
  eq('模型 + 组：只剩 seed 404', combo.films, ['查看结果 seed 404']);
  eq('模型 + 组：计数 1 / 5', combo.count, '筛选中 · 1 / 5 张');

  await search('blue');
  const blue = await evaluate(snap);
  eq('再叠加搜索 blue：仍是 seed 404', blue.films, ['查看结果 seed 404']);
  check('查看器跟着显示 seed 404', blue.viewerAlt === 'seed 404', blue.viewerAlt);

  await search('xyz');
  const none = await evaluate(snap);
  eq('搜不到：胶片空', none.films, []);
  check('搜不到：胶片空提示', none.filmEmpty.includes('没有符合筛选的结果'), none.filmEmpty);
  eq('搜不到：查看器空态标题', none.viewerEmptyStrong, '没有符合筛选的结果');
  check('搜不到：meta 也说明', none.meta.includes('没有符合当前筛选的结果'), none.meta);
  eq('搜不到：计数 0 / 5', none.count, '筛选中 · 0 / 5 张');

  await clearFilters();

  /* ⑥ 搜索（seed / 正向 / 负向 / 画师串 / 全局词，多词 AND） */
  await search('1girl');
  eq('搜索 1girl → seed 101 / 505 / 404', (await evaluate(snap)).films, [
    '查看结果 seed 101',
    '查看结果 seed 505',
    '查看结果 seed 404',
  ]);
  await search('lowres');
  eq('搜索负向 lowres → seed 101', (await evaluate(snap)).films, ['查看结果 seed 101']);
  await search('global');
  eq('搜索全局词 global → seed 101', (await evaluate(snap)).films, ['查看结果 seed 101']);
  await search('artist:a');
  eq('搜索画师串 artist:a → seed 101', (await evaluate(snap)).films, ['查看结果 seed 101']);
  await search('red 1girl');
  eq('多词 AND：red + 1girl → seed 101 / 505', (await evaluate(snap)).films, [
    '查看结果 seed 101',
    '查看结果 seed 505',
  ]);
  await clearFilters();

  /* ⑦ 日期 */
  await selectFilter('按日期筛选', 'today');
  eq('日期 today → seed 202 / 101', (await evaluate(snap)).films, ['查看结果 seed 202', '查看结果 seed 101']);
  await selectFilter('按日期筛选', '7d');
  eq('日期 7d → 202 / 101 / 303', (await evaluate(snap)).films, [
    '查看结果 seed 202',
    '查看结果 seed 101',
    '查看结果 seed 303',
  ]);
  await selectFilter('按日期筛选', '30d');
  eq('日期 30d → 202 / 101 / 303 / 505', (await evaluate(snap)).films, [
    '查看结果 seed 202',
    '查看结果 seed 101',
    '查看结果 seed 303',
    '查看结果 seed 505',
  ]);
  await selectFilter('按日期筛选', 'all');
  eq('日期回到全部 → 5 张', (await evaluate(snap)).films.length, 5);

  /* ⑧ 删除结果后，已不存在的组筛选项自动回退「全部组」 */
  await selectFilter('按组筛选', 'b2::g3');
  const beforeDelete = await evaluate(snap);
  eq('删前：b2::g3 只剩 505 / 404', beforeDelete.films, ['查看结果 seed 505', '查看结果 seed 404']);
  await evaluate(`(async () => {
    await window.__nai.actions.deleteResult('r5');
    await window.__nai.actions.deleteResult('r4');
    return true;
  })()`, { awaitPromise: true });
  const afterDelete = await evaluate(snap);
  eq('删掉该组全部结果后：胶片回到剩余 3 张', afterDelete.films, [
    '查看结果 seed 202',
    '查看结果 seed 101',
    '查看结果 seed 303',
  ]);
  eq('删后过期筛选自动回退全部组', afterDelete.group, 'all');
  eq('删后计数回到「共 3 张」', afterDelete.count, '共 3 张');
  check('删后清除按钮禁用、不再筛选中', afterDelete.clearDisabled === true && afterDelete.query === '' && afterDelete.model === 'all' && afterDelete.date === 'all', JSON.stringify({ dis: afterDelete.clearDisabled, q: afterDelete.query, m: afterDelete.model, d: afterDelete.date }));

  /* ⑨ 胶片底部多选删除：选择模式只改勾选，不抢查看器；删除前二次确认。 */
  const multiDelete = await evaluate(`
    (async () => {
      const before = window.__nai.state.results.length;
      const enter = [...document.querySelectorAll('.film-selection-bar button')]
        .find((b) => b.textContent.trim() === '多选删除');
      if (!enter) return { error: '没有「多选删除」按钮' };
      enter.click();
      const films = [...document.querySelectorAll('.filmstrip .film')];
      if (films.length < 2) return { error: '可选结果不足 2 张', films: films.length };
      films[0].click();
      films[1].click();
      const selected = [...document.querySelectorAll('.filmstrip .film')]
        .filter((item) => item.getAttribute('aria-pressed') === 'true').length;
      const count = document.querySelector('.film-selection-count')?.textContent ?? '';
      const deleteButton = [...document.querySelectorAll('.film-selection-bar button')]
        .find((b) => b.textContent.trim() === '删除所选');
      if (!deleteButton) return { error: '没有「删除所选」按钮', selected, count };
      deleteButton.click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const modal = document.querySelector('.modal-backdrop');
      const title = modal?.querySelector('h2')?.textContent ?? '';
      const confirm = [...(modal?.querySelectorAll('button') ?? [])]
        .find((b) => b.textContent.trim() === '删除所选');
      if (!confirm) return { error: '批量删除没有确认按钮', title, selected, count };
      confirm.click();
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && window.__nai.state.results.length !== before - 2) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return {
        before,
        after: window.__nai.state.results.length,
        selected,
        count,
        title,
        selectionBar: Boolean(document.querySelector('.film-selection-bar')),
      };
    })()
  `, { awaitPromise: true });
  check('多选删除入口存在', !multiDelete?.error, JSON.stringify(multiDelete));
  eq('多选删除选中两张', multiDelete?.selected, 2);
  eq('多选删除计数文案', multiDelete?.count, '已选 2 张');
  check('多选删除有明确确认标题', multiDelete?.title === '删除选中的 2 张结果？', multiDelete?.title ?? '');
  eq('多选删除结果数量减少两张', multiDelete?.after, (multiDelete?.before ?? 0) - 2);
  check('批量删除后工具条仍在胶片底部', multiDelete?.selectionBar === true, JSON.stringify(multiDelete));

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
