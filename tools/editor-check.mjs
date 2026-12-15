#!/usr/bin/env node
/**
 * 提示词编辑器（§3.7 第 2 项）的浏览器复核（2026-12-15）。
 *
 * 走真实 UI：正向 / 负向提示词工具条 → 输入与字数 → 撤销 / 重做（含 Ctrl+Z / Ctrl+Y）
 * → 提示词库菜单（内置词条 + 固定标签）→ 一键重置 → 全屏编辑与 Esc 关闭。
 *
 * 用法：
 *   node tools/serve.mjs
 *   chrome --headless=new --disable-gpu --no-first-run --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
 *   node tools/editor-check.mjs [--port 9333] [--url http://127.0.0.1:8787/]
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
  await waitFor(
    `!!window.__nai?.state?.batch && !!document.querySelector('textarea[aria-label="正向提示词"]')`,
    { label: '启动 + 右栏提示词编辑器' },
  );

  /* ---------- 小工具表达式 ---------- */
  const posRoot = `document.querySelector('textarea[aria-label="正向提示词"]').closest('.prompt-editor')`;
  const negRoot = `document.querySelector('textarea[aria-label="负向提示词"]').closest('.prompt-editor')`;

  /* ① 结构与初始状态 */
  const initial = await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    const root = ${posRoot};
    const btn = (text) => [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === text);
    return {
      value: area.value,
      count: root.querySelector('.prompt-count')?.textContent ?? '',
      buttons: [...root.querySelectorAll('.prompt-tools button')].map((b) => b.textContent.trim()),
      undoDisabled: btn('撤销')?.disabled ?? null,
      redoDisabled: btn('重做')?.disabled ?? null,
      resetDisabled: btn('重置')?.disabled ?? null,
      hasHighlight: Boolean(root.querySelector('.hl-details')),
    };
  })()`);
  eq('正向编辑器工具条 = 撤销/重做/提示词库/全屏/重置', initial.buttons, ['撤销', '重做', '提示词库', '全屏', '重置']);
  check('初始值为空、字数 0', initial.value === '' && initial.count === '0 字', `${JSON.stringify(initial.value)} / ${initial.count}`);
  check('初始撤销/重做/重置都禁用', initial.undoDisabled === true && initial.redoDisabled === true && initial.resetDisabled === true);
  check('仍保留只读语法高亮折叠块', initial.hasHighlight === true);

  /* ② 输入 → 字数 → state 同步 */
  await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    area.value = '1girl';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const after1 = await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    const root = ${posRoot};
    const g = window.__nai.state.batch.groups.find((item) => item.id === window.__nai.state.selectedGroupId);
    const btn = (text) => [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === text);
    return { count: root.querySelector('.prompt-count')?.textContent, prompt: g?.prompt, undoDisabled: btn('撤销')?.disabled };
  })()`);
  check('输入后字数 = 5 字', after1.count === '5 字', after1.count);
  check('输入同步到 state.group.prompt', after1.prompt === '1girl', after1.prompt);
  check('有内容后撤销解禁', after1.undoDisabled === false);

  /* ③ 时间窗内连续输入合并 → 一次撤销回到空，重做恢复 */
  await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    area.value = '1girl, solo';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '撤销').click();
    return true;
  })()`);
  eq('连续输入的合并步：一次撤销回到空', await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`), '');
  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '重做').click();
    return true;
  })()`);
  eq('重做恢复为 1girl, solo', await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`), '1girl, solo');

  /* ④ 键盘 Ctrl+Z / Ctrl+Y */
  await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    return true;
  })()`);
  eq('Ctrl+Z 撤销', await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`), '');
  await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
    return true;
  })()`);
  eq('Ctrl+Y 重做', await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`), '1girl, solo');

  /* ⑤ 全屏编辑 → 主输入框同步 → Esc 关闭并还焦点 */
  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '全屏').click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.prompt-full .prompt-full-area'))`, { label: '全屏编辑器打开' });
  const fullBefore = await evaluate(`(() => ({
    value: document.querySelector('.prompt-full-area').value,
    count: document.querySelector('.prompt-full .prompt-count')?.textContent,
    role: document.querySelector('.prompt-full')?.getAttribute('role'),
  }))()`);
  check('全屏打开时带当前文本', fullBefore.value === '1girl, solo', fullBefore.value);
  check('全屏带字数', fullBefore.count === '11 字', fullBefore.count);
  check('全屏是 dialog', fullBefore.role === 'dialog');

  await evaluate(`(() => {
    const area = document.querySelector('.prompt-full-area');
    area.value = '1girl, solo, smile';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const fullAfter = await evaluate(`(() => {
    const main = document.querySelector('textarea[aria-label="正向提示词"]');
    const g = window.__nai.state.batch.groups.find((item) => item.id === window.__nai.state.selectedGroupId);
    return { main: main.value, prompt: g?.prompt, fullCount: document.querySelector('.prompt-full .prompt-count')?.textContent };
  })()`);
  check('全屏输入同步回主输入框', fullAfter.main === '1girl, solo, smile', fullAfter.main);
  check('全屏输入同步到 state', fullAfter.prompt === '1girl, solo, smile', fullAfter.prompt);
  check('全屏字数同步', fullAfter.fullCount === '18 字', fullAfter.fullCount);

  await evaluate(`(() => {
    const area = document.querySelector('.prompt-full-area');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return true;
  })()`);
  await waitFor(`!document.querySelector('.prompt-full')`, { label: 'Esc 关闭全屏' });
  check('Esc 关闭全屏并把焦点还给主输入框', await evaluate(`document.activeElement === document.querySelector('textarea[aria-label="正向提示词"]')`));

  /* ⑥ 提示词库：内置词条 + 固定标签库 */
  await evaluate(`(async () => {
    await window.__nai.actions.saveLibraryItem('fragments', { name: '测试固定标签', tags: ['smile', 'blush'] });
    return true;
  })()`, { awaitPromise: true });
  await waitFor(`Boolean(document.querySelector('textarea[aria-label="正向提示词"]'))`, { label: '重画后主输入框还在' });

  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '提示词库').click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.menu'))`, { label: '提示词库菜单打开' });
  const menu = await evaluate(`(() => {
    const m = document.querySelector('.menu');
    return {
      title: m.querySelector('.menu-title')?.textContent ?? '',
      labels: [...m.querySelectorAll('.menu-item')].map((b) => b.querySelector('.menu-label')?.textContent ?? b.textContent.trim()),
      disabled: [...m.querySelectorAll('.menu-item')].filter((b) => b.disabled).length,
    };
  })()`);
  check('菜单标题标明「正向 / 追加到末尾」', menu.title.includes('正向') && menu.title.includes('追加到末尾'), menu.title);
  check('菜单包含内置正向词条', menu.labels.includes('场景背景'), JSON.stringify(menu.labels));
  check('菜单包含用户的固定标签', menu.labels.includes('测试固定标签'), JSON.stringify(menu.labels));
  check('没有禁用占位项', menu.disabled === 0);

  await evaluate(`document.querySelector('.menu .menu-item').click(); true`);
  const inserted = await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="正向提示词"]');
    const g = window.__nai.state.batch.groups.find((item) => item.id === window.__nai.state.selectedGroupId);
    return {
      value: area.value,
      prompt: g?.prompt,
      menuOpen: Boolean(document.querySelector('.menu')),
      focused: document.activeElement === area,
    };
  })()`);
  eq('点词条后按 `, ` 追加到末尾', inserted.value, '1girl, solo, smile, detailed background, scenery');
  check('插入同步到 state', inserted.prompt === inserted.value, inserted.prompt);
  check('点完菜单关闭', inserted.menuOpen === false);
  check('点完焦点回到输入框', inserted.focused === true);

  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '撤销').click();
    return true;
  })()`);
  eq('插入是独立一步：撤销后回到插入前', await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`), '1girl, solo, smile');
  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '重做').click();
    return true;
  })()`);
  eq('重做恢复插入后的文本', await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`), '1girl, solo, smile, detailed background, scenery');

  /* ⑦ 一键重置 + 撤销恢复 */
  const beforeReset = await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`);
  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '重置').click();
    return true;
  })()`);
  const afterReset = await evaluate(`(() => {
    const root = ${posRoot};
    return {
      value: document.querySelector('textarea[aria-label="正向提示词"]').value,
      toast: document.querySelector('.toast')?.textContent ?? '',
      resetDisabled: [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '重置')?.disabled,
    };
  })()`);
  check('重置把文本清空', afterReset.value === '');
  check('重置有提示且按钮变为禁用', afterReset.toast.includes('已清空提示词') && afterReset.resetDisabled === true, afterReset.toast);
  await evaluate(`(() => {
    const root = ${posRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '撤销').click();
    return true;
  })()`);
  check('撤销恢复重置前的文本', (await evaluate(`document.querySelector('textarea[aria-label="正向提示词"]').value`)) === beforeReset);

  /* ⑧ 负向编辑器同样有工具条，词条库为负向 */
  await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="负向提示词"]');
    area.value = 'bad hands';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const negState = await evaluate(`(() => {
    const area = document.querySelector('textarea[aria-label="负向提示词"]');
    const root = ${negRoot};
    const g = window.__nai.state.batch.groups.find((item) => item.id === window.__nai.state.selectedGroupId);
    return {
      value: area.value,
      negative: g?.negative,
      count: root.querySelector('.prompt-count')?.textContent,
      buttons: [...root.querySelectorAll('.prompt-tools button')].map((b) => b.textContent.trim()),
    };
  })()`);
  eq('负向编辑器词条 = 同五件套', negState.buttons, ['撤销', '重做', '提示词库', '全屏', '重置']);
  check('负向输入同步 state，字数 9 字', negState.negative === 'bad hands' && negState.count === '9 字', `${negState.negative} / ${negState.count}`);

  await evaluate(`(() => {
    const root = ${negRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '提示词库').click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.menu'))`, { label: '负向词条库菜单打开' });
  const negMenu = await evaluate(`(() => {
    const m = document.querySelector('.menu');
    return {
      title: m.querySelector('.menu-title')?.textContent ?? '',
      labels: [...m.querySelectorAll('.menu-item')].map((b) => b.querySelector('.menu-label')?.textContent ?? b.textContent.trim()),
    };
  })()`);
  check('负向菜单标题标明负向', negMenu.title.includes('负向'), negMenu.title);
  check('菜单含负向内置词条', negMenu.labels.includes('手部问题'), JSON.stringify(negMenu.labels));
  await evaluate(`document.querySelector('.menu .menu-item').click(); true`);
  check(
    '负向插入追加到末尾',
    (await evaluate(`document.querySelector('textarea[aria-label="负向提示词"]').value`)) ===
      'bad hands, extra fingers, missing fingers, fused fingers',
    await evaluate(`document.querySelector('textarea[aria-label="负向提示词"]').value`),
  );

  /* ⑨ 全屏里打开词条库：菜单浮在上层；Esc 先关菜单，再关全屏 */
  await evaluate(`(() => {
    const root = ${negRoot};
    [...root.querySelectorAll('.prompt-tools button')].find((b) => b.textContent.trim() === '全屏').click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.prompt-full-area'))`, { label: '负向全屏打开' });
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.prompt-full-head button')].find((b) => b.textContent.trim() === '提示词库');
    btn.click();
    return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.menu'))`, { label: '全屏内词条库打开' });
  const layers = await evaluate(`(() => {
    const menu = document.querySelector('.menu-layer');
    const full = document.querySelector('.prompt-full-backdrop');
    return {
      menu: Number(getComputedStyle(menu).zIndex) || 0,
      full: Number(getComputedStyle(full).zIndex) || 0,
    };
  })()`);
  check('全屏内菜单浮在全屏之上', layers.menu > layers.full, JSON.stringify(layers));

  await evaluate(`(() => {
    const area = document.querySelector('.prompt-full-area');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return true;
  })()`);
  await waitFor(`!document.querySelector('.menu')`, { label: 'Esc 先关词条库菜单' });
  check('Esc 只关菜单，全屏仍在', await evaluate(`Boolean(document.querySelector('.prompt-full'))`));
  await evaluate(`(() => {
    const area = document.querySelector('.prompt-full-area');
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return true;
  })()`);
  await waitFor(`!document.querySelector('.prompt-full')`, { label: '再按 Esc 关全屏' });
  check('第二次 Esc 关掉全屏', await evaluate(`!document.querySelector('.prompt-full')`));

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
