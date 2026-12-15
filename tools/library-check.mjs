#!/usr/bin/env node
/**
 * 库导入导出的浏览器复核（2026-12-15）。
 *
 * 走真实 UI：库页 → 四类库各存一条 → 点「导出 JSON」（拦下 Blob 读回）→
 * 删一条画师串 → 用刚导出的文件重新导入（应补回、id 不变）→ 再导入一次（应全部跳过）→
 * 切到角色页导入裸数组（应按当前页归属）。
 *
 * 用法：
 *   node tools/serve.mjs
 *   chrome --headless=new --disable-gpu --no-first-run --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
 *   node tools/library-check.mjs [--port 9333] [--url http://127.0.0.1:8787/]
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

  /* ① 四类库各存一条，切到库页 */
  await evaluate(
    `(async () => {
      const a = window.__nai.actions;
      await a.saveLibraryItem('artists', { name: '测试画师', text: 'artist:alpha, {artist:beta}', tags: ['tag-a'] });
      await a.saveLibraryItem('characters', { name: '测试角色', bodyTags: ['1girl', 'red eyes'], defaultNegative: 'bad hands' });
      await a.saveLibraryItem('wardrobes', { name: '测试衣柜', gender: 'female', tags: ['dress'] });
      await a.saveLibraryItem('fragments', { name: '测试标签', tags: ['smile'] });
      return true;
    })()`,
    { awaitPromise: true },
  );
  await evaluate(`window.__nai.actions.setView('library'); true`);
  await waitFor(`Boolean(document.querySelector('.lib-import'))`, { label: '库页渲染' });

  const seed = await evaluate(`(() => {
    const l = window.__nai.state.library;
    return { artists: l.artists.length, characters: l.characters.length, wardrobes: l.wardrobes.length, fragments: l.fragments.length };
  })()`);
  eq('四类库各 1 条', seed, { artists: 1, characters: 1, wardrobes: 1, fragments: 1 });

  /* ② 点「导出 JSON」，拦下 Blob 与下载名 */
  await evaluate(`(() => {
    window.__libTest = { text: null, download: null };
    const realCreate = URL.createObjectURL.bind(URL);
    const realClick = HTMLAnchorElement.prototype.click;
    window.__libTest.restore = () => {
      URL.createObjectURL = realCreate;
      HTMLAnchorElement.prototype.click = realClick;
    };
    URL.createObjectURL = (blob) => {
      if (blob && blob.type === 'application/json') {
        blob.text().then((t) => { window.__libTest.text = t; });
      }
      return realCreate(blob);
    };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.download.endsWith('.json')) window.__libTest.download = this.download;
    };
    return true;
  })()`);

  const exportBtn = await evaluate(
    `(() => {
      const btn = [...document.querySelectorAll('.lib-import button')].find((b) => b.textContent.trim() === '导出 JSON');
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
  );
  check('库页有「导出 JSON」按钮', exportBtn);
  await waitFor(`Boolean(window.__libTest?.text)`, { label: '导出 Blob 读到内容' });

  const exported = await evaluate(`(() => ({
    download: window.__libTest.download,
    toast: document.querySelector('.toast')?.textContent ?? '',
    text: window.__libTest.text,
  }))()`);
  check('下载名符合 绘境-库-YYYYMMDD-HHmm.json', /^绘境-库-\d{8}-\d{4}\.json$/.test(String(exported.download)), exported.download);
  check('toast 报出导出条数', String(exported.toast).includes('共 4 条'), exported.toast);

  let doc = null;
  try {
    doc = JSON.parse(exported.text);
  } catch {
    doc = null;
  }
  check('导出文件是合法 JSON', Boolean(doc));
  eq('导出对象带四类库', doc && ['artists', 'characters', 'wardrobes', 'fragments'].map((k) => (doc[k] ?? []).length), [1, 1, 1, 1]);
  check('导出元信息带 app / kind / version', doc?.app === '绘境实验室' && doc?.kind === 'library' && doc?.version === 1);
  const exportedArtistId = doc?.artists?.[0]?.id ?? null;
  check('导出的画师串带 id', Boolean(exportedArtistId), String(exportedArtistId));

  /* ③ 删掉这条画师串，再用导出的文件导入，应补回且 id 不变 */
  await evaluate(
    `(async () => {
      const a = window.__nai.state.library.artists[0];
      await window.__nai.actions.deleteLibraryItem('artists', a.id);
      return true;
    })()`,
    { awaitPromise: true },
  );
  await waitFor(`window.__nai.state.library.artists.length === 0`, { label: '画师串已删' });

  async function importJsonText(text, fileName) {
    return evaluate(
      `(async () => {
        const file = new File([${JSON.stringify(text)}], ${JSON.stringify(fileName)}, { type: 'application/json' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.querySelector('.lib-import input[type=file]');
        if (!input) return { ok: false, why: '没有文件输入框' };
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      })()`,
      { awaitPromise: true },
    );
  }

  await importJsonText(exported.text, 'library.json');
  await waitFor(`window.__nai.state.library.artists.length === 1`, { label: '重新导入补回画师串' });
  const reimported = await evaluate(`(() => {
    const item = window.__nai.state.library.artists[0];
    return {
      id: item?.id ?? null,
      text: item?.text ?? '',
      toast: document.querySelector('.toast')?.textContent ?? '',
    };
  })()`);
  eq('补回的画师串保留原 id', reimported.id, exportedArtistId);
  check('补回的画师串正文一致', reimported.text === 'artist:alpha, {artist:beta}', reimported.text);
  check('toast 报出已导入 1 条（画师串 1）', reimported.toast.includes('已导入 1 条') && reimported.toast.includes('画师串 1'), reimported.toast);

  /* ④ 同一份文件再导入一次：应全部跳过 */
  await importJsonText(exported.text, 'library.json');
  await waitFor(
    `(document.querySelector('.toast')?.textContent ?? '').includes('没有新增条目')`,
    { label: '重复导入被跳过' },
  );
  const second = await evaluate(`(() => {
    const l = window.__nai.state.library;
    return {
      counts: [l.artists.length, l.characters.length, l.wardrobes.length, l.fragments.length],
      toast: document.querySelector('.toast')?.textContent ?? '',
    };
  })()`);
  eq('重复导入后四类库数量不变', second.counts, [1, 1, 1, 1]);
  check('toast 报出跳过重复 4 条', second.toast.includes('跳过重复 4 条'), second.toast);

  /* ⑤ 切到角色页，导入裸数组：应归到当前页（角色） */
  await evaluate(
    `(() => {
      const tab = [...document.querySelectorAll('.lib-tabs button')].find((b) => b.textContent.startsWith('角色'));
      if (!tab) return false;
      tab.click();
      return true;
    })()`,
  );
  await waitFor(`window.__nai.state.view === 'library' && document.querySelector('.lib-tabs button.is-on')?.textContent.startsWith('角色')`, { label: '切到角色页' });

  await importJsonText(JSON.stringify([{ name: '导入角色', bodyTags: ['2girls'] }]), 'characters.json');
  await waitFor(`window.__nai.state.library.characters.length === 2`, { label: '裸数组按角色导入' });
  const bare = await evaluate(`(() => {
    const list = window.__nai.state.library.characters;
    return { count: list.length, names: list.map((c) => c.name), toast: document.querySelector('.toast')?.textContent ?? '' };
  })()`);
  check('裸数组进了角色库', bare.names.includes('导入角色'), JSON.stringify(bare.names));
  check('toast 报出角色 1', bare.toast.includes('角色 1'), bare.toast);

  await evaluate(`window.__libTest?.restore?.(); true`);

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
