#!/usr/bin/env node
/**
 * Vibe Transfer 浏览器验收：同一源图 / 模型 / Information Extracted
 * 连续发起两次，第一次写缓存，第二次命中同一条 IndexedDB 记录。
 */

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const port = arg('port', '9333');
const url = arg('url', 'http://127.0.0.1:8787/');
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let seq = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const slot = pending.get(message.id);
  if (!slot) return;
  pending.delete(message.id);
  if (message.error) slot.reject(new Error(message.error.message));
  else slot.resolve(message.result);
};

function send(method, params = {}, sessionId) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function check(name, value) {
  if (!value) throw new Error(`✗ ${name}`);
  console.log(`✓ ${name}`);
}

const target = await send('Target.createTarget', { url });
const attached = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
const session = attached.sessionId;
await send('Runtime.enable', {}, session);
await new Promise((resolve) => setTimeout(resolve, 450));

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面执行失败');
  return result.result?.value;
}

const first = await evaluate(`(async () => {
  const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
  window.__nai.state.settings.apiBaseUrl = ${JSON.stringify(new URL(url).origin)};
  window.__nai.state.settings.proxyUrl = '';
  window.__nai.state.token = 'pst-test-token';
  window.__nai.state.results = [{
    id: 'vibe-browser-result', blob, mime: 'image/png', model: 'nai-diffusion-4-5-full',
    width: 1, height: 1, seed: 7, groupId: 'g', batchId: 'b', artistText: '',
    promptRaw: 'browser vibe', promptSubmitted: 'browser vibe', negative: '', params: {},
  }];
  await window.__nai.actions.vibeTransferResult('vibe-browser-result', { informationExtracted: 0.7, strength: 0.6 });
  return {
    info: window.__nai.state.batch?.shared?.vibeInformationExtracted,
    strength: window.__nai.state.batch?.shared?.vibeStrength,
    encoded: Boolean(window.__nai.state.batch?.shared?.vibeEncoding),
  };
})()`);
check('首次 Vibe 编码创建草稿', first?.encoded && first.info === 0.7 && first.strength === 0.6);

const second = await evaluate(`(async () => {
  await window.__nai.actions.vibeTransferResult('vibe-browser-result', { informationExtracted: 0.7, strength: 0.8 });
  return {
    strength: window.__nai.state.batch?.shared?.vibeStrength,
    encoded: Boolean(window.__nai.state.batch?.shared?.vibeEncoding),
  };
})()`);
check('第二次同参数复用编码并保留新 Strength', second?.encoded && second.strength === 0.8);

const cache = await evaluate(`new Promise((resolve, reject) => {
  const request = indexedDB.open('nai-studio-vibes');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const get = request.result.transaction('encodings', 'readonly').objectStore('encodings').getAll();
    get.onsuccess = () => resolve(get.result.map((item) => ({ modelId: item.modelId, informationExtracted: item.informationExtracted })));
    get.onerror = () => reject(get.error);
  };
})`);
check('IndexedDB 只保留一条同组合编码缓存', Array.isArray(cache) && cache.length === 1 && cache[0].informationExtracted === 0.7);

ws.close();
console.log('全部通过');
