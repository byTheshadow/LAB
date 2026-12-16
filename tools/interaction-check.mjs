#!/usr/bin/env node
/**
 * 交互回归检查（2026-12-11 任务单的三项修复，浏览器自动复核）。
 *
 * 为什么要有这个工具：这三项都是「操作期待 ≠ 实际行为」，单元测试只能证明纯函数
 * （选中状态机 / 拼装顺序），**证明不了「点了一下真的换图」**。这里用真实 Chrome + 真 DOM
 * 点真按钮，跑 mock 服务出图，然后读 `window.__nai.state` 与页面元素对账。
 *
 * 用法：
 *   1) node tools/serve.mjs                                   # 静态 + mock，8787
 *   2) chrome --headless=new --disable-gpu --no-first-run `
 *        --remote-debugging-port=9222 --user-data-dir=<临时目录> about:blank
 *   3) node tools/interaction-check.mjs [--port 9222] [--url http://127.0.0.1:8787/] [--verbose]
 *
 * 实现注意（踩过的坑）：
 *   - 本机 headless 里一次 CDP 往返很慢（软件光栅 + backdrop-filter），所以**刻意把断言批量
 *     塞进很少的几次 Runtime.evaluate**，返回对象在 Node 侧逐条判；不要一句一个 evaluate。
 *   - 不要用 Storage.clearDataForOrigin 清 IndexedDB：应用一直持有连接，这个命令会卡住。
 *     改成让应用自己 `actions.deleteResult()` 删干净，再 `actions.newBatch()`。
 *   - 会改写同源的 localStorage 设置（基地址=本机 mock、Key=pst-test、自动队列已确认），
 *     所以**不要指向真实账号的页面**。
 *
 * 退出码：任一断言失败 / 页面有 JS 报错 = 1；连不上 CDP = 2。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const url = arg('url', 'http://127.0.0.1:8787/');
const port = arg('port', '9222');
const origin = new URL(url).origin;
const verbose = args.includes('--verbose');
const runTimeout = Number(arg('timeout', '240000'));
const shotDir = arg('shots', 'shots');

let failed = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  const line = `${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`;
  lines.push(line);
  console.log(line);
}
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, ok ? '' : `实际 ${JSON.stringify(actual)} / 期望 ${JSON.stringify(expected)}`);
  return ok;
}
function log(message) {
  if (verbose) console.log(`  · ${message}`);
}

/* ---------------- 最小 CDP 客户端（同 tools/mobile-audit.mjs） ---------------- */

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

/* ---------------- 主流程 ---------------- */

async function main() {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const client = await connect(version.webSocketDebuggerUrl);

  // 每次检查用**独立的浏览器上下文**：IndexedDB / localStorage 都是干净的。
  // 复用同一个 profile 反复跑会踩到上一次残留的连接 —— 本机 headless 下 openDb() 会一直不返回，
  // 表现就是「页面只有壳、state.batch 永远是 null」。
  let contextId = null;
  try {
    const context = await client.send('Target.createBrowserContext', { disposeOnDetach: false });
    contextId = context.browserContextId;
    log(`独立浏览器上下文 ${contextId}`);
  } catch (error) {
    log(`createBrowserContext 不可用（${error.message}），退回默认上下文`);
  }

  const created = await client.send('Target.createTarget', {
    url: 'about:blank',
    ...(contextId ? { browserContextId: contextId } : {}),
  });
  const attached = await client.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
  const session = attached.sessionId;

  const jsErrors = [];
  client.onEvent((msg) => {
    if (msg.sessionId !== session) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      jsErrors.push(String(msg.params?.exceptionDetails?.exception?.description ?? '未知异常').split('\n')[0]);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      jsErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });

  await client.send('Page.enable', {}, session);
  await client.send('Runtime.enable', {}, session);
  // 桌面三列视口：既贴近真实使用，也让截图能同时看到左栏组行、中间查看器、右栏参数。
  await client.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
    session,
  );
  // 软件光栅下动效会让每次往返都变慢；本检查不验证动效，按「减少动效」跑。
  await client.send(
    'Emulation.setEmulatedMedia',
    { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] },
    session,
  );

  async function evaluate(expression, { awaitPromise = false } = {}) {
    const result = await client.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise, userGesture: true },
      session,
    );
    if (result.exceptionDetails) {
      const message = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`页面执行失败：${message}\n表达式前 200 字：${expression.trim().slice(0, 200)}`);
    }
    return result.result?.value;
  }

  async function waitFor(expression, { timeout = runTimeout, label = expression, interval = 1000, diagnostics = null } = {}) {
    const deadline = Date.now() + timeout;
    const started = Date.now();
    while (Date.now() < deadline) {
      if ((await evaluate(expression)) === true) return true;
      if (verbose) log(`等待「${label}」… 已 ${Math.round((Date.now() - started) / 1000)}s`);
      await sleep(interval);
    }
    let extra = '';
    if (diagnostics) {
      try {
        extra = `\n诊断：${JSON.stringify(await evaluate(diagnostics))}`;
      } catch (error) {
        extra = `\n诊断读取失败：${error.message}`;
      }
    }
    throw new Error(`等待超时：${label}${extra}`);
  }

  /** 跑批等待 + 超时诊断（引擎状态 / 任务错误 / 底栏按钮）。 */
  const RUN_DIAGNOSTICS = `(() => {
    const s = window.__nai.state;
    const btn = document.querySelector('.params-foot .btn.pri');
    return {
      batchStatus: s.batch?.status,
      running: s.engineRunning,
      results: s.results.length,
      notice: s.notice?.text ?? null,
      tasks: (s.tasks ?? []).map((t) => ({ status: t.status, error: t.error?.message ?? null })),
      foot: btn ? { text: btn.textContent.trim(), disabled: btn.disabled } : null,
      modal: Boolean(document.querySelector('.modal-backdrop')),
    };
  })()`;

  async function shot(name) {
    await mkdir(shotDir, { recursive: true });
    const data = await client.send('Page.captureScreenshot', { format: 'png' }, session);
    const file = `${shotDir}/${name}.png`;
    await writeFile(file, Buffer.from(data.data, 'base64'));
    log(`截图 ${file}`);
    return file;
  }

  /* ---- 0. 用「新文档注入」写 mock 设置，只导航一次 ---- */
  //
  // 早先的写法是「先开一次页面 → 写 localStorage → 再导航一次」，在本机 headless 上会
  // 偶发卡在 `openDb()`：同一源连开两次页面时，上一次的 IndexedDB 连接还没释放。
  // 改成 `Page.addScriptToEvaluateOnNewDocument`：脚本在文档开始前就跑，第一次加载就带着
  // mock 设置，只有一次导航，也就没有「旧连接挡新连接」的窗口。
  await client.send(
    'Page.addScriptToEvaluateOnNewDocument',
    {
      source: `
        try {
          localStorage.setItem('nai-studio:settings:v1', JSON.stringify({
            apiBaseUrl: ${JSON.stringify(origin)}, proxyUrl: '', rememberKey: true,
            intervalPref: 'fixed', intervalSec: 1,
          }));
          localStorage.setItem('nai-studio:token', 'pst-test');
          localStorage.setItem('nai-studio:auto-queue-confirmed:v1', '1');
        } catch (error) { /* 私人模式 / 存储被禁：让应用自己报错 */ }
      `,
    },
    session,
  );
  await client.send('Page.navigate', { url }, session);
  await waitFor(`!!window.__nai?.state?.batch && !!document.querySelector('.group-row')`, {
    timeout: 90000,
    label: '应用启动（等 IndexedDB 真实时间）',
    diagnostics: `(() => ({
      hasNai: Boolean(window.__nai),
      hasState: Boolean(window.__nai?.state),
      batch: window.__nai?.state?.batch ? 'yes' : 'null',
      bodyText: document.body.innerText.trim().slice(0, 120),
    }))()`,
  });

  /* ---- 1. 清干净：删掉旧结果 + 新草稿批次（不用 Storage.clearDataForOrigin） ---- */
  const initial = await evaluate(
    `(async () => {
      const { actions, state } = window.__nai;
      for (const result of [...state.results]) await actions.deleteResult(result.id);
      await actions.newBatch();
      return {
        results: state.results.length,
        follow: state.viewerFollow,
        selected: state.selectedResultId,
        groups: state.batch.groups.length,
        model: state.batch.shared.model,
      };
    })()`,
    { awaitPromise: true },
  );
  eq('初始：结果历史为空', initial.results, 0);
  eq('初始：跟随模式是 auto', initial.follow, 'auto');
  eq('初始：选中项为空', initial.selected, null);
  eq('初始：默认模型 V5 Curated（走 mock）', initial.model, 'nai-diffusion-5-curated');

  /* ---- 2. 三组各 1 张 ---- */
  const prepared = await evaluate(`
    (() => {
      const { actions, state } = window.__nai;
      while (state.batch.groups.length < 3) actions.addGroup();
      const prompts = ['A group, red sky', 'B group, blue sea', 'C group, green field'];
      state.batch.groups.forEach((group, i) => { group.prompt = prompts[i]; group.count = 1; });
      state.batch.shared.intervalSec = 0.5;
      actions.renderBatchView();
      actions.setRightTab('group');
      return {
        groups: state.batch.groups.length,
        prompts: state.batch.groups.map((g) => g.prompt),
      };
    })()
  `);
  eq('准备：3 组', prepared.groups, 3);

  /* ---- 3. 跑一批（点开始按钮，走真实链路） ---- */
  await evaluate(`document.querySelector('.params-foot .btn.pri').click(); true`);
  await waitFor(
    `(() => { const s = window.__nai.state; return s.batch?.status === 'done' && s.results.length >= 3 && !s.engineRunning; })()`,
    { label: '首批 3 张跑完', diagnostics: RUN_DIAGNOSTICS },
  );

  const afterRun = await evaluate(`
    (() => {
      const s = window.__nai.state;
      const img = document.querySelector('.viewer .frame img');
      return {
        results: s.results.map((r) => ({ id: r.id, groupId: r.groupId, promptPrefix: r.promptPrefix })),
        groups: s.batch.groups.map((g) => g.id),
        follow: s.viewerFollow,
        selected: s.selectedResultId,
        frameSrc: img ? img.getAttribute('src') : null,
      };
    })()
  `);
  eq('跑完：3 条结果', afterRun.results.length, 3);
  eq('结果前插（results[0] 是最新一张）', afterRun.results[0].groupId, afterRun.groups[2]);
  eq('问题 3：跑完自动停在最后一张（C 组）', afterRun.selected, afterRun.results[0].id);
  eq('问题 3：模式仍是 auto', afterRun.follow, 'auto');
  check(
    '查看器里是真实图片（blob URL）',
    Boolean(afterRun.frameSrc?.startsWith('blob:')),
    afterRun.frameSrc ?? '无 img',
  );

  /* ---- 4. 钉住：点胶片 → 角标 + 开关文案 ---- */
  const pinned = await evaluate(`
    (() => {
      document.querySelectorAll('.film')[2].click();
      const s = window.__nai.state;
      const badge = document.querySelector('.frame-chips .is-pinned');
      const toggle = [...document.querySelectorAll('.tools button')]
        .map((b) => b.textContent.trim())
        .find((t) => t === '已钉住' || t === '跟随最新');
      return { follow: s.viewerFollow, selected: s.selectedResultId, badge: badge?.textContent ?? '', toggle };
    })()
  `);
  eq('点胶片 = 钉住那张', { follow: pinned.follow, selected: pinned.selected }, { follow: 'pinned', selected: afterRun.results[2].id });
  eq('钉住：查看器角标写「已钉住」', pinned.badge, '已钉住');
  eq('钉住：工具条开关显示「已钉住」', pinned.toggle, '已钉住');
  await shot('interaction-pin');

  /* ---- 5. 跟随最新开关：一键回到最新 ---- */
  const followed = await evaluate(`
    (() => {
      [...document.querySelectorAll('.tools button')]
        .find((b) => /^(已钉住|跟随最新)$/.test(b.textContent.trim()))
        ?.click();
      const s = window.__nai.state;
      const toggle = [...document.querySelectorAll('.tools button')]
        .map((b) => b.textContent.trim())
        .find((t) => t === '已钉住' || t === '跟随最新');
      return { follow: s.viewerFollow, selected: s.selectedResultId, toggle };
    })()
  `);
  eq('开关切回 auto + 显示最新一张', { follow: followed.follow, selected: followed.selected }, { follow: 'auto', selected: afterRun.results[0].id });
  eq('开关文案回到「跟随最新」', followed.toggle, '跟随最新');

  /* ---- 6. 问题 1：点左栏组行 → 查看器换成该组的图 ---- */
  const rowStates = await evaluate(`
    (() => {
      const out = [];
      for (let i = 0; i < 3; i += 1) {
        // 每次重新查：selectGroup 会重画左栏，旧节点会脱离文档。
        document.querySelectorAll('.group-row')[i].click();
        const s = window.__nai.state;
        const img = document.querySelector('.viewer .frame img');
        out.push({
          groupId: s.selectedGroupId,
          follow: s.viewerFollow,
          selected: s.selectedResultId,
          src: img ? img.getAttribute('src') : null,
        });
      }
      return out;
    })()
  `);
  const latestOf = (groupId) => afterRun.results.find((r) => r.groupId === groupId)?.id ?? null;
  const srcs = new Set();
  rowStates.forEach((state, index) => {
    const letter = 'ABC'[index];
    eq(`问题 1：点 ${letter} 组 → 选中组切换`, state.groupId, afterRun.groups[index]);
    eq(`问题 1：点 ${letter} 组 → 显示该组最新一张`, state.selected, latestOf(afterRun.groups[index]));
    eq(`问题 1：点 ${letter} 组后回到 auto`, state.follow, 'auto');
    check(`问题 1：${letter} 组真的画出了图`, Boolean(state.src?.startsWith('blob:')), state.src ?? '无 img');
    if (state.src) srcs.add(state.src);
  });
  eq('问题 1：三组换的是三张不同的图', srcs.size, 3);

  /* ---- 7. 问题 2：全局正向词（UI 输入 → 预览 → 请求 → 落库 → 跨批次继承） ---- */
  const prefixField = await evaluate(`
    (() => {
      [...document.querySelectorAll('.params-tabs button')].find((b) => b.textContent.trim() === '共用').click();
      const ta = document.querySelector('textarea[aria-label="全局正向词（所有组共用）"]');
      if (!ta) return null;
      const before = { value: ta.value, preview: ta.parentElement.querySelector('.hint')?.textContent ?? '' };
      ta.value = 'global style';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      const after = { value: ta.value, preview: ta.parentElement.querySelector('.hint')?.textContent ?? '' };
      return { before, after, stored: window.__nai.state.batch.shared.promptPrefix };
    })()
  `);
  check('共用页有「全局正向词」输入框', Boolean(prefixField), prefixField ? '' : '找不到 textarea');
  eq('默认值：空', prefixField?.before?.value, '');
  check(
    '默认预览：全局词为空时不占位',
    String(prefixField?.before?.preview ?? '').includes('实际拼装顺序：<画师串>, <本组 prompt>, very aesthetic'),
    prefixField?.before?.preview ?? '',
  );
  eq('输入后写回批次', prefixField?.stored, 'global style');
  eq(
    '预览：全局词在最前，质量词仍在最后',
    prefixField?.after?.preview,
    '实际拼装顺序：global style, <画师串>, <本组 prompt>, very aesthetic, masterpiece, no text',
  );
  await shot('interaction-shared');

  // 点右下角主按钮 = 再跑一批（新批次 + 立即开始），验证全局词进请求、进快照、跨批次继承
  await evaluate(`document.querySelector('.params-foot .btn.pri').click(); true`);
  await waitFor(
    `(() => { const s = window.__nai.state; return s.results.length >= 6 && s.batch?.status === 'done' && !s.engineRunning; })()`,
    { label: '再跑一批跑完（全局词生效）', diagnostics: RUN_DIAGNOSTICS },
  );

  const after = await evaluate(`
    (() => {
      const s = window.__nai.state;
      const latest = s.results[0];
      return {
        batchPrefix: s.batch.shared.promptPrefix,
        resultPrefix: latest?.promptPrefix ?? null,
        submitted: latest?.promptSubmitted ?? '',
        selected: s.selectedResultId,
        latestId: latest?.id ?? null,
        follow: s.viewerFollow,
        count: s.results.length,
      };
    })()
  `);
  eq('全局词：新批次继承（再跑一批不丢）', after.batchPrefix, 'global style');
  eq('全局词：结果快照记录', after.resultPrefix, 'global style');
  check('全局词：提交文本以它开头', String(after.submitted).startsWith('global style, '), after.submitted);
  check(
    '全局词：质量词仍在最后',
    String(after.submitted).endsWith('very aesthetic, masterpiece, no text'),
    after.submitted,
  );
  check('全局词：没有双逗号', !String(after.submitted).includes(',,'), after.submitted);
  eq('再跑一批：查看器仍跟到最新一张', after.selected, after.latestId);
  eq('再跑一批：结果累计 6 条', after.count, 6);

  /* ---- 8. 组的复制（右键菜单 / 整组文本 / 复制为新组） ---- */

  // 8.0 给 A 组写一个负向，才能断言「正向一行 + 负向一行」
  const copySetup = await evaluate(`
    (() => {
      document.querySelectorAll('.group-row')[0].click();
      const areas = document.querySelectorAll('.params-body textarea');
      const negative = areas[1];
      negative.value = 'lowres, bad hands';
      negative.dispatchEvent(new Event('input', { bubbles: true }));
      const group = window.__nai.state.batch.groups[0];
      return { prompt: group.prompt, negative: group.negative, textareas: areas.length };
    })()
  `);
  eq('复制准备：A 组负向已写入', copySetup.negative, 'lowres, bad hands');

  let clipboardGranted = false;
  try {
    await client.send(
      'Browser.grantPermissions',
      {
        origin,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
        ...(contextId ? { browserContextId: contextId } : {}),
      },
    );
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: true }, session);
    clipboardGranted = true;
  } catch (error) {
    log(`剪贴板权限申请失败，改用页面内探针：${error.message}`);
  }

  // 8.1 右键组行 → 菜单结构与标题
  const menu = await evaluate(`
    (() => {
      const row = document.querySelectorAll('.group-row')[0];
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 320 }));
      const panel = document.querySelector('.menu');
      if (!panel) return null;
      return {
        title: panel.querySelector('.menu-title')?.textContent ?? '',
        labels: [...panel.querySelectorAll('.menu-item .menu-label')].map((x) => x.textContent),
        hints: [...panel.querySelectorAll('.menu-item .menu-hint')].map((x) => x.textContent),
        focused: panel.contains(document.activeElement),
      };
    })()
  `);
  check('右键组行弹出菜单', Boolean(menu), menu ? '' : '没有 .menu');
  eq('菜单标题是 A 组', menu?.title, 'A 组');
  eq('菜单项', menu?.labels, ['复制正向提示词', '复制负向提示词', '复制整组提示词', '复制为新组']);
  check('菜单打开后焦点在菜单里（键盘可用）', menu?.focused === true);
  await shot('interaction-copy');

  // 8.2 点「复制整组提示词」→ 菜单关闭 + 提示 + 剪贴板文本
  const copyAction = await evaluate(`
    (async () => {
      const target = [...document.querySelectorAll('.menu-item')]
        .find((b) => b.querySelector('.menu-label')?.textContent === '复制整组提示词');
      target.click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        toast: document.querySelector('.toast')?.textContent ?? '',
        open: Boolean(document.querySelector('.menu')),
      };
    })()
  `, { awaitPromise: true });
  eq('复制后菜单关闭', copyAction.open, false);
  check('复制后有提示', /已复制 A 组的整组提示词/.test(copyAction.toast), copyAction.toast);

  let copiedText = null;
  if (clipboardGranted) {
    try {
      copiedText = await evaluate('navigator.clipboard.readText()', { awaitPromise: true });
    } catch (error) {
      log(`读系统剪贴板失败：${error.message}`);
    }
  }
  if (copiedText === null) {
    // 退路：在页面里装一个 writeText 探针，再复制一次，验证「应用交给剪贴板的文本」
    copiedText = await evaluate(`
      (async () => {
        const original = navigator.clipboard;
        let captured = null;
        try {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (text) => { captured = text; } },
          });
        } catch (error) { return 'PROBE_FAILED:' + error.message; }
        const row = document.querySelectorAll('.group-row')[0];
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 320 }));
        [...document.querySelectorAll('.menu-item')]
          .find((b) => b.querySelector('.menu-label')?.textContent === '复制整组提示词').click();
        await new Promise((r) => setTimeout(r, 150));
        try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: original }); } catch (error) { /* 忽略 */ }
        return captured;
      })()
    `, { awaitPromise: true });
    log('系统剪贴板不可读，已用页面内探针比对文本');
  }
  // 系统剪贴板在 Windows 上会把 \n 变成 \r\n，比对前统一成 \n。
  eq(
    '剪贴板文本 = 正向一行 + 负向一行',
    String(copiedText ?? '').replace(/\r\n/g, '\n'),
    'A group, red sky\nlowres, bad hands',
  );

  // 8.3 Esc 关闭
  const escaped = await evaluate(`
    (() => {
      const row = document.querySelectorAll('.group-row')[0];
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 320 }));
      const opened = Boolean(document.querySelector('.menu'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return { opened, closed: !document.querySelector('.menu') };
    })()
  `);
  check('Esc 关闭菜单', escaped.opened && escaped.closed, JSON.stringify(escaped));

  // 8.4 组行上的复制按钮（手机 / 触屏入口）也能开菜单
  const viaButton = await evaluate(`
    (() => {
      document.querySelector('.group-row .group-copy').click();
      const panel = document.querySelector('.menu');
      const result = { open: Boolean(panel), title: panel?.querySelector('.menu-title')?.textContent ?? '' };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return result;
    })()
  `);
  check('组行复制按钮能开菜单', viaButton.open, JSON.stringify(viaButton));
  eq('按钮菜单标题也是 A 组', viaButton.title, 'A 组');

  // 8.5 复制为新组：插在 A 后面、内容一致、选中新组
  const dup = await evaluate(`
    (() => {
      const row = document.querySelectorAll('.group-row')[0];
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 320 }));
      [...document.querySelectorAll('.menu-item')]
        .find((b) => b.querySelector('.menu-label')?.textContent === '复制为新组').click();
      const s = window.__nai.state;
      const groups = s.batch.groups;
      return {
        count: groups.length,
        ids: groups.map((g) => g.id),
        prompts: groups.map((g) => g.prompt),
        negatives: groups.map((g) => g.negative),
        counts: groups.map((g) => g.count),
        secondPrompt: groups[1]?.prompt ?? null,
        secondNegative: groups[1]?.negative ?? null,
        secondCount: groups[1]?.count ?? null,
        selectedGroupId: s.selectedGroupId,
        selectedResultId: s.selectedResultId,
        onRow: document.querySelector('.group-row.is-on .group-letter')?.textContent ?? '',
        firstRowIdDifferent: groups[0].id !== groups[1].id,
      };
    })()
  `);
  eq('复制为新组：组数 3 → 4', dup.count, 4);
  check('复制为新组：是新 id 且插在 A 后面', dup.firstRowIdDifferent && dup.ids[1] === dup.selectedGroupId, JSON.stringify(dup.ids));
  eq('复制为新组：prompt 一样', dup.secondPrompt, 'A group, red sky');
  eq('复制为新组：负向一样', dup.secondNegative, 'lowres, bad hands');
  eq('复制为新组：张数一样', dup.secondCount, 1);
  eq('复制为新组：选中新组', dup.selectedGroupId, dup.ids[1]);
  eq('复制为新组：左栏高亮 B', dup.onRow, 'B');
  eq('复制为新组：查看器回到空态（新组还没有图）', dup.selectedResultId, null);

  /* ---- 9. 单张下载选择 + 导出清洁副本 ---- */
  const exportProbe = await evaluate(`
    (async () => {
      // 9.0 选中最新一张并打开回查
      document.querySelectorAll('.film')[0].click();
      const singleDownload = [...document.querySelectorAll('.tools button')].find(
        (b) => b.textContent.trim() === '下载',
      );
      if (!singleDownload) return { error: '工具条里没有「下载」' };
      singleDownload.click();
      const downloadChooser = document.querySelector('.modal-backdrop');
      if (!downloadChooser) return { error: '单张下载选择框没打开' };
      const downloadChoice = {
        buttons: [...downloadChooser.querySelectorAll('.actions button')].map((b) => b.textContent.trim()),
        explainsClean: downloadChooser.textContent.includes('移除 PNG 文本元数据'),
      };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      const openDetail = [...document.querySelectorAll('.tools button')].find((b) => b.textContent.trim() === '回查');
      if (!openDetail) return { error: '工具条里没有「回查」' };
      openDetail.click();
      const modal = document.querySelector('.modal-backdrop');
      if (!modal) return { error: '回查弹窗没打开' };

      const state = window.__nai.state;
      const targetId = state.selectedResultId;
      const target = state.results.find((r) => r.id === targetId);
      if (!target) return { error: '没有选中结果' };

      const pngClean = await import('/js/image/png-clean.js');
      const pngMeta = await import('/js/image/png-meta.js');
      const original = new Uint8Array(await target.blob.arrayBuffer());

      // 拦截 URL.createObjectURL 与 <a download>.click()：拿到导出真正生成的那个 Blob 和文件名
      async function runExport(label) {
        const button = [...document.querySelectorAll('.modal button')].find(
          (b) => b.textContent.trim() === label,
        );
        if (!button) return { error: '找不到按钮：' + label };
        let captured = null;
        let fileName = null;
        const originalCreate = URL.createObjectURL.bind(URL);
        const originalClick = HTMLAnchorElement.prototype.click;
        URL.createObjectURL = (blob) => { captured = blob; return originalCreate(blob); };
        HTMLAnchorElement.prototype.click = function () {
          if (this.download) fileName = this.download;
          return originalClick.call(this);
        };
        button.click();
        await new Promise((r) => setTimeout(r, 600));
        URL.createObjectURL = originalCreate;
        HTMLAnchorElement.prototype.click = originalClick;
        if (!captured) return { error: label + ' 没有生成 Blob' };
        const bytes = new Uint8Array(await captured.arrayBuffer());
        const textChunks = await pngMeta.readPngTextChunks(bytes);
        return {
          fileName,
          toast: document.querySelector('.toast')?.textContent ?? '',
          textCount: pngClean.countPngChunks(bytes),
          types: pngClean.listPngChunkTypes(bytes),
          keywords: textChunks.map((chunk) => chunk.keyword),
          size: bytes.length,
        };
      }

      const clean = await runExport('导出清洁副本');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      return {
        targetId,
        downloadChoice,
        seed: target.seed ?? null,
        originalText: pngClean.countPngChunks(original),
        originalTypes: pngClean.listPngChunkTypes(original),
        originalKeywords: (await pngMeta.readPngTextChunks(original)).map((chunk) => chunk.keyword),
        originalMeta: await pngMeta.readPngMetadata(original).then((m) => ({
          prompt: (m.fields?.prompt ?? '').slice(0, 40),
          negative: (m.fields?.negative ?? '').slice(0, 20),
        })).catch((e) => ({ error: String(e?.message ?? e) })),
        clean,
      };
    })()
  `, { awaitPromise: true });

  check('单张下载能打开选择框', Boolean(exportProbe?.downloadChoice), JSON.stringify(exportProbe?.error ?? ''));
  if (exportProbe?.downloadChoice) {
    eq(
      '单张下载提供原图 / 清洁副本两个选项',
      exportProbe.downloadChoice.buttons.slice(0, 2),
      ['下载原图', '下载清洁副本'],
    );
    eq('单张下载说明清洁副本会移除 PNG 附加数据', exportProbe.downloadChoice.explainsClean, true);
  }

  check('回查里能点出「导出清洁副本」', Boolean(exportProbe?.clean?.fileName), JSON.stringify(exportProbe?.error ?? ''));
  if (exportProbe?.clean?.fileName) {
    eq('原图确实带文本块（否则这条测试等于空转）', exportProbe.originalText >= 3, true);
    check(
      '原图文本块里有 Comment（内含 prompt）',
      (exportProbe.originalKeywords ?? []).includes('Comment'),
      JSON.stringify(exportProbe.originalKeywords),
    );
    check('原图 Comment 能读出 prompt', Boolean(exportProbe.originalMeta?.prompt), JSON.stringify(exportProbe.originalMeta));

    eq('清洁副本文件名带 _clean', exportProbe.clean.fileName.includes('_clean.png'), true);
    eq('清洁副本：文本块 0 个', exportProbe.clean.textCount, 0);
    eq('清洁副本：一个文本块关键字都不剩', exportProbe.clean.keywords, []);
    eq(
      '清洁副本：只剩 IHDR / IDAT / IEND',
      exportProbe.clean.types,
      ['IHDR', 'IDAT', 'IEND'],
    );
    check(
      '清洁副本提示词已消失（viewer 同款解析读不到 Comment）',
      !(exportProbe.clean.keywords ?? []).includes('Comment'),
      JSON.stringify(exportProbe.clean.keywords),
    );
    check(
      '清洁副本 toast 报出「去掉 N 个块、剩余 0」',
      /去掉 \d+ 个元数据块/.test(exportProbe.clean.toast) && /剩余 0/.test(exportProbe.clean.toast),
      exportProbe.clean.toast,
    );

    log(`原图文本块 ${exportProbe.originalText} 个（${(exportProbe.originalKeywords ?? []).join(', ')}）→ 清洁 ${exportProbe.clean.textCount}`);
  }

  /* ---- 10. 官方能力：从已有结果发起图生图 / 增强 ---- */
  const img2imgProbe = await evaluate(`
    (async () => {
      const state = window.__nai.state;
      const sourceId = state.selectedResultId;
      const source = state.results.find((item) => item.id === sourceId);
      if (!source) return { error: '没有可用的来源结果' };

      const detailButton = [...document.querySelectorAll('.tools button')]
        .find((b) => b.textContent.trim() === '回查');
      if (!detailButton) return { error: '工具条里没有「回查」' };
      detailButton.click();
      const detail = document.querySelector('.modal-backdrop');
      const img2imgButton = [...detail.querySelectorAll('button')]
        .find((b) => b.textContent.trim() === '图生图 / 增强');
      if (!img2imgButton) return { error: '回查弹窗里没有「图生图 / 增强」' };
      img2imgButton.click();

      const dialog = document.querySelector('.modal-backdrop');
      const ranges = [...dialog.querySelectorAll('input[type="range"]')];
      if (ranges.length !== 2) return { error: '图生图弹窗没有两个范围控件', ranges: ranges.length };
      ranges[0].value = '0.42';
      ranges[0].dispatchEvent(new Event('input', { bubbles: true }));
      ranges[1].value = '0.18';
      ranges[1].dispatchEvent(new Event('input', { bubbles: true }));
      const start = [...dialog.querySelectorAll('.actions button')]
        .find((b) => b.textContent.trim() === '新建图生图任务');
      if (!start) return { error: '图生图弹窗没有新建按钮' };
      start.click();
      await new Promise((resolve) => setTimeout(resolve, 250));

      const draft = window.__nai.state.batch;
      const draftInfo = {
        status: draft?.status ?? null,
        origin: draft?.origin ?? null,
        strength: draft?.shared?.img2imgStrength ?? null,
        noise: draft?.shared?.img2imgNoise ?? null,
        hasImage: Boolean(draft?.shared?.imageBlob),
        sourceResultId: draft?.shared?.imageSourceResultId ?? null,
        modalClosed: !document.querySelector('.modal-backdrop'),
        button: document.querySelector('.params-foot .btn.pri')?.textContent.trim() ?? null,
      };
      if (!draftInfo.hasImage) return { sourceId, draftInfo };

      document.querySelector('.params-foot .btn.pri').click();
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const current = window.__nai.state;
        if (current.batch?.status === 'done' && current.results.length >= 7 && !current.engineRunning) break;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      const current = window.__nai.state;
      const result = current.results[0];
      return {
        sourceId,
        draftInfo,
        status: current.batch?.status ?? null,
        running: current.engineRunning,
        resultCount: current.results.length,
        result: result ? {
          action: result.action ?? null,
          sourceResultId: result.sourceResultId ?? null,
          strength: result.img2imgStrength ?? null,
          noise: result.img2imgNoise ?? null,
          hasBlob: Boolean(result.blob),
        } : null,
      };
    })()
  `, { awaitPromise: true });

  check('图生图入口能从回查弹窗打开', img2imgProbe?.draftInfo?.modalClosed === true, JSON.stringify(img2imgProbe?.error ?? img2imgProbe));
  if (img2imgProbe?.draftInfo) {
    eq('图生图草稿保存来源结果 ID', img2imgProbe.draftInfo.sourceResultId, img2imgProbe.sourceId);
    eq('图生图草稿 Strength', img2imgProbe.draftInfo.strength, 0.42);
    eq('图生图草稿 Noise', img2imgProbe.draftInfo.noise, 0.18);
    eq('图生图草稿保留底图 Blob', img2imgProbe.draftInfo.hasImage, true);
    eq('图生图草稿 origin action', img2imgProbe.draftInfo.origin?.action, 'img2img');
  }
  eq('图生图批次走完', img2imgProbe?.status, 'done');
  eq('图生图新结果 action', img2imgProbe?.result?.action, 'img2img');
  eq('图生图新结果来源 ID', img2imgProbe?.result?.sourceResultId, img2imgProbe?.sourceId);
  eq('图生图新结果 Strength', img2imgProbe?.result?.strength, 0.42);
  eq('图生图新结果 Noise', img2imgProbe?.result?.noise, 0.18);
  eq('图生图新结果有图片 Blob', img2imgProbe?.result?.hasBlob, true);

  /* ---- 11. 官方能力：从已有结果发起局部重绘 / infill ---- */
  const inpaintProbe = await evaluate(`
    (async () => {
      const state = window.__nai.state;
      const sourceId = state.selectedResultId;
      const source = state.results.find((item) => item.id === sourceId);
      if (!source) return { error: '没有可用的局部重绘来源结果' };

      const detailButton = [...document.querySelectorAll('.tools button')]
        .find((b) => b.textContent.trim() === '回查');
      if (!detailButton) return { error: '工具条里没有「回查」' };
      detailButton.click();
      const detailDeadline = Date.now() + 2000;
      let detail = document.querySelector('.modal-backdrop');
      while (!detail && Date.now() < detailDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        detail = document.querySelector('.modal-backdrop');
      }
      if (!detail) return { error: '回查弹窗未及时出现' };
      const inpaintButton = [...detail.querySelectorAll('button')]
        .find((b) => b.textContent.trim() === '局部重绘');
      if (!inpaintButton) return { error: '回查弹窗里没有「局部重绘」' };
      inpaintButton.click();

      const dialogDeadline = Date.now() + 2000;
      let dialog = document.querySelector('.modal-backdrop');
      while (!dialog || !dialog.querySelector('.inpaint-mask-preview')) {
        if (Date.now() >= dialogDeadline) return { error: '局部重绘弹窗未及时出现' };
        await new Promise((resolve) => setTimeout(resolve, 25));
        dialog = document.querySelector('.modal-backdrop');
      }
      const maskCanvas = dialog.querySelector('.inpaint-mask-preview');
      if (!maskCanvas) return { error: '局部重绘弹窗没有遮罩画布' };
      await new Promise((resolve) => setTimeout(resolve, 350));
      const rect = maskCanvas.getBoundingClientRect();
      const x = rect.left + rect.width * 0.5;
      const y = rect.top + rect.height * 0.5;
      maskCanvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x - 20, clientY: y }));
      maskCanvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x + 20, clientY: y }));
      maskCanvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x + 20, clientY: y }));

      const ranges = [...dialog.querySelectorAll('input[type="range"]')];
      const strength = ranges.at(-1);
      if (!strength) return { error: '局部重绘弹窗没有 Strength 控件' };
      strength.value = '0.55';
      strength.dispatchEvent(new Event('input', { bubbles: true }));
      const start = [...dialog.querySelectorAll('.actions button')]
        .find((b) => b.textContent.trim() === '新建局部重绘任务');
      if (!start) return { error: '局部重绘弹窗没有新建按钮' };
      start.click();
      await new Promise((resolve) => setTimeout(resolve, 350));

      const draft = window.__nai.state.batch;
      const draftInfo = {
        status: draft?.status ?? null,
        origin: draft?.origin ?? null,
        strength: draft?.shared?.inpaintStrength ?? null,
        hasImage: Boolean(draft?.shared?.imageBlob),
        hasMask: Boolean(draft?.shared?.maskBlob),
        sourceResultId: draft?.shared?.imageSourceResultId ?? null,
        modalClosed: !document.querySelector('.modal-backdrop'),
      };
      if (!draftInfo.hasMask) return { sourceId, draftInfo };

      document.querySelector('.params-foot .btn.pri').click();
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const current = window.__nai.state;
        if (current.batch?.status === 'done' && current.results.length >= 8 && !current.engineRunning) break;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      const current = window.__nai.state;
      const result = current.results[0];
      return {
        sourceId,
        draftInfo,
        status: current.batch?.status ?? null,
        running: current.engineRunning,
        resultCount: current.results.length,
        result: result ? {
          action: result.action ?? null,
          sourceResultId: result.sourceResultId ?? null,
          strength: result.inpaintStrength ?? null,
          hasBlob: Boolean(result.blob),
        } : null,
      };
    })()
  `, { awaitPromise: true });

  check('局部重绘入口能从回查弹窗打开', inpaintProbe?.draftInfo?.modalClosed === true, JSON.stringify(inpaintProbe?.error ?? inpaintProbe));
  if (inpaintProbe?.draftInfo) {
    eq('局部重绘草稿保存来源结果 ID', inpaintProbe.draftInfo.sourceResultId, inpaintProbe.sourceId);
    eq('局部重绘草稿 Strength', inpaintProbe.draftInfo.strength, 0.55);
    eq('局部重绘草稿保留底图 Blob', inpaintProbe.draftInfo.hasImage, true);
    eq('局部重绘草稿保留遮罩 Blob', inpaintProbe.draftInfo.hasMask, true);
    eq('局部重绘草稿 origin action', inpaintProbe.draftInfo.origin?.action, 'infill');
  }
  eq('局部重绘批次走完', inpaintProbe?.status, 'done');
  eq('局部重绘新结果 action', inpaintProbe?.result?.action, 'infill');
  eq('局部重绘新结果来源 ID', inpaintProbe?.result?.sourceResultId, inpaintProbe?.sourceId);
  eq('局部重绘新结果 Strength', inpaintProbe?.result?.strength, 0.55);
  eq('局部重绘新结果有图片 Blob', inpaintProbe?.result?.hasBlob, true);

  /* ---- 12. 官方能力：从已有结果发起单张 Precise Reference ---- */
  const referenceProbe = await evaluate(`
    (async () => {
      const state = window.__nai.state;
      const sourceId = state.selectedResultId;
      const source = state.results.find((item) => item.id === sourceId);
      if (!source) return { error: '没有可用的参考图来源结果' };

      const detailButton = [...document.querySelectorAll('.tools button')]
        .find((b) => b.textContent.trim() === '回查');
      if (!detailButton) return { error: '工具条里没有「回查」' };
      detailButton.click();
      const detail = document.querySelector('.modal-backdrop');
      const referenceButton = [...detail.querySelectorAll('button')]
        .find((b) => b.textContent.trim() === '参考图');
      if (!referenceButton) return { error: '回查弹窗里没有「参考图」' };
      referenceButton.click();

      const dialog = document.querySelector('.modal-backdrop');
      if (!dialog?.querySelector('.reference-source-preview')) return { error: '参考图弹窗没有来源预览' };
      const select = dialog.querySelector('select[aria-label="参考图类型"]');
      const ranges = [...dialog.querySelectorAll('input[type="range"]')];
      const outfit = dialog.querySelector('input[type="checkbox"]');
      if (!select || ranges.length !== 1 || !outfit) {
        return { error: 'V5 参考图弹窗控件不完整', ranges: ranges.length, hasSelect: Boolean(select), hasOutfit: Boolean(outfit) };
      }
      select.value = 'characterAndStyle';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      ranges[0].value = '2.25';
      ranges[0].dispatchEvent(new Event('input', { bubbles: true }));
      outfit.checked = true;
      outfit.dispatchEvent(new Event('change', { bubbles: true }));
      const start = [...dialog.querySelectorAll('.actions button')]
        .find((b) => b.textContent.trim() === '新建参考图任务');
      if (!start) return { error: '参考图弹窗没有新建按钮' };
      start.click();
      await new Promise((resolve) => setTimeout(resolve, 350));

      const draft = window.__nai.state.batch;
      const draftInfo = {
        status: draft?.status ?? null,
        origin: draft?.origin ?? null,
        type: draft?.shared?.preciseReferenceType ?? null,
        strength: draft?.shared?.preciseReferenceStrength ?? null,
        preferSameOutfit: draft?.shared?.preciseReferencePreferSameOutfit ?? null,
        hasReference: Boolean(draft?.shared?.referenceImageBlob),
        sourceResultId: draft?.shared?.referenceSourceResultId ?? null,
        modalClosed: !document.querySelector('.modal-backdrop'),
      };
      if (!draftInfo.hasReference) return { sourceId, draftInfo };

      document.querySelector('.params-foot .btn.pri').click();
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const current = window.__nai.state;
        if (current.batch?.status === 'done' && current.results.length >= 9 && !current.engineRunning) break;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      const current = window.__nai.state;
      const result = current.results[0];
      return {
        sourceId,
        draftInfo,
        status: current.batch?.status ?? null,
        running: current.engineRunning,
        resultCount: current.results.length,
        result: result ? {
          action: result.action ?? null,
          referenceSourceResultId: result.referenceSourceResultId ?? null,
          type: result.preciseReferenceType ?? null,
          strength: result.preciseReferenceStrength ?? null,
          preferSameOutfit: result.preciseReferencePreferSameOutfit ?? null,
          hasBlob: Boolean(result.blob),
        } : null,
      };
    })()
  `, { awaitPromise: true });

  check('参考图入口能从回查弹窗打开', referenceProbe?.draftInfo?.modalClosed === true, JSON.stringify(referenceProbe?.error ?? referenceProbe));
  if (referenceProbe?.draftInfo) {
    eq('参考图草稿保存来源结果 ID', referenceProbe.draftInfo.sourceResultId, referenceProbe.sourceId);
    eq('参考图草稿类型', referenceProbe.draftInfo.type, 'characterAndStyle');
    eq('参考图草稿 Strength', referenceProbe.draftInfo.strength, 2.25);
    eq('参考图草稿 Prefer same outfit', referenceProbe.draftInfo.preferSameOutfit, true);
    eq('参考图草稿保留参考图 Blob', referenceProbe.draftInfo.hasReference, true);
    eq('参考图草稿 origin action', referenceProbe.draftInfo.origin?.action, 'generate');
  }
  eq('参考图批次走完', referenceProbe?.status, 'done');
  eq('参考图新结果 action', referenceProbe?.result?.action, 'generate');
  eq('参考图新结果来源 ID', referenceProbe?.result?.referenceSourceResultId, referenceProbe?.sourceId);
  eq('参考图新结果类型', referenceProbe?.result?.type, 'characterAndStyle');
  eq('参考图新结果 Strength', referenceProbe?.result?.strength, 2.25);
  eq('参考图新结果 Prefer same outfit', referenceProbe?.result?.preferSameOutfit, true);
  eq('参考图新结果有图片 Blob', referenceProbe?.result?.hasBlob, true);

  if (contextId) {
    try {
      await client.send('Target.disposeBrowserContext', { browserContextId: contextId });
    } catch (error) {
      log(`释放浏览器上下文失败：${error.message}`);
    }
  }
  client.close();

  if (jsErrors.length > 0) {
    check(`页面无 JS 报错（${jsErrors.length} 条）`, false, jsErrors.slice(0, 3).join(' | '));
  } else {
    check('页面无 JS 报错', true);
  }

  console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（${lines.length} 项断言）`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`\n检查失败：${error.message}`);
  process.exitCode = 2;
});
