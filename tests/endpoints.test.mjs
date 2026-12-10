import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BASE_URL,
  joinEndpoint,
  normalizeBaseUrl,
  normalizeProxyUrl,
  resolveEndpoint,
  wrapWithProxy,
  isOfficialBaseUrl,
  isLocalBaseUrl,
  describeEndpoint,
} from '../js/api/endpoints.js';

test('默认基地址是官方地址', () => {
  assert.equal(normalizeBaseUrl(''), DEFAULT_BASE_URL);
  assert.equal(normalizeBaseUrl('   '), DEFAULT_BASE_URL);
  assert.equal(normalizeBaseUrl(null), DEFAULT_BASE_URL);
});

test('基地址去尾斜杠，保留路径前缀', () => {
  assert.equal(normalizeBaseUrl('https://image.novelai.net/'), 'https://image.novelai.net');
  assert.equal(normalizeBaseUrl('https://api.example.com/nai/v1/'), 'https://api.example.com/nai/v1');
});

test('非法基地址抛出中文错误', () => {
  assert.throws(() => normalizeBaseUrl('ftp://x'), /只支持 http/);
  assert.throws(() => normalizeBaseUrl('not a url'), /不是合法 URL/);
});

test('空代理表示直连', () => {
  assert.equal(normalizeProxyUrl(''), '');
  assert.equal(
    joinEndpoint('https://image.novelai.net', '/ai/generate-image-stream'),
    'https://image.novelai.net/ai/generate-image-stream',
  );
});

test('代理模板：{url} 编码一次', () => {
  const target = 'https://image.novelai.net/ai/generate-image-stream';
  assert.equal(
    wrapWithProxy('https://proxy.example/?url={url}', target),
    `https://proxy.example/?url=${encodeURIComponent(target)}`,
  );
});

test('代理前缀：保留原路径与查询', () => {
  assert.equal(
    wrapWithProxy('https://proxy.example/nai/', 'https://image.novelai.net/user/subscription?x=1'),
    'https://proxy.example/nai/user/subscription?x=1',
  );
});

test('第三方基地址 + 查询参数', () => {
  const url = resolveEndpoint({
    baseUrl: 'https://third.example/nai/v1/',
    proxyUrl: '',
    path: '/user/subscription',
    query: { a: '1', b: 2 },
  });
  assert.equal(url, 'https://third.example/nai/v1/user/subscription?a=1&b=2');
});

test('基地址 + 代理组合：先拼基地址再套代理', () => {
  const url = resolveEndpoint({
    baseUrl: 'https://third.example/nai',
    proxyUrl: 'https://proxy.example/?u={url}',
    path: '/ai/generate-image-stream',
  });
  const encoded = encodeURIComponent('https://third.example/nai/ai/generate-image-stream');
  assert.equal(url, `https://proxy.example/?u=${encoded}`);
});

test('识别官方地址', () => {
  assert.equal(isOfficialBaseUrl('https://image.novelai.net'), true);
  assert.equal(isOfficialBaseUrl('https://image.novelai.net/v1'), true);
  assert.equal(isOfficialBaseUrl('https://third.example'), false);
});

test('识别本机 mock 地址', () => {
  assert.equal(isLocalBaseUrl('http://127.0.0.1:8787'), true);
  assert.equal(isLocalBaseUrl('http://localhost:8787/'), true);
  assert.equal(isLocalBaseUrl('http://[::1]:8787'), true);
  assert.equal(isLocalBaseUrl('https://image.novelai.net'), false);
  assert.equal(isLocalBaseUrl('https://mock.novelai.example'), false);
});

test('describeEndpoint 报告模式', () => {
  assert.equal(describeEndpoint({}).mode, 'direct');
  assert.equal(describeEndpoint({ proxyUrl: 'https://p/?u={url}' }).mode, 'template');
  assert.equal(describeEndpoint({ proxyUrl: 'https://p/nai' }).mode, 'prefix');
  assert.equal(describeEndpoint({ baseUrl: 'https://third.example' }).official, false);
});

test('非法代理地址被拒绝', () => {
  assert.throws(() => normalizeProxyUrl('javascript:alert(1)'), /只支持 http/);
  assert.throws(() => normalizeProxyUrl('::bad::'), /不是合法 URL/);
});
