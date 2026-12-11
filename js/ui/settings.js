/**
 * 设置页：Key、两个地址、连接测试、风险确认、本地数据。
 *
 * 每个区块是一个玻璃面板；连接结果是真实的 tier / 到期 / Anlas / Opus 额度。
 */

import { h, field, checkbox, clear, formatDate, formatBytes } from './dom.js';
import { describeEndpoint, isLocalBaseUrl, DEFAULT_BASE_URL } from '../api/endpoints.js';
import { maskToken } from '../data/settings.js';
import { renderDisclaimerPanel } from './disclaimer.js';

function block(title, children, subtitle) {
  return h(
    'section',
    { class: 'panel' },
    h(
      'div',
      { class: 'panel-head' },
      h('h2', { class: 'panel-title' }, title),
      subtitle ? h('span', { class: 'panel-sub' }, subtitle) : null,
      h('div', { class: 'spacer' }),
    ),
    h('div', { class: 'panel-body' }, ...children),
  );
}

export function createSettingsView(app) {
  const root = h('div', { class: 'settings-page' });

  function endpointPreview(apiValue, proxyValue) {
    try {
      const info = describeEndpoint({ baseUrl: apiValue, proxyUrl: proxyValue });
      const target = `${info.base}/user/subscription`;
      const proxied =
        info.mode === 'template'
          ? info.proxy.split('{url}').join(encodeURIComponent(target))
          : info.mode === 'prefix'
            ? `${info.proxy}/user/subscription`
            : target;
      return { info, target, proxied, error: null };
    } catch (error) {
      return { info: null, target: '', proxied: '', error: error.message };
    }
  }

  function buildKeyBlock() {
    const { settings, token } = app.state;
    const keyInput = h('input', {
      type: 'password',
      value: token,
      placeholder: '粘贴 API Key',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'API Key',
    });
    const show = checkbox('显示', false, (checked) => {
      keyInput.type = checked ? 'text' : 'password';
    });
    const remember = checkbox('记住 Key（不勾选只存 sessionStorage）', settings.rememberKey, (checked) => {
      app.actions.saveSettings({ rememberKey: checked });
    });

    return block('Key', [
      h(
        'p',
        { class: 'hint' },
        '官方 Key 来自官网 Account → Get Persistent API Token（前缀 pst-）；第三方端点用它自己发放的 Key，不要求前缀。Key 只存在本浏览器；如果你把基地址或代理指向第三方，它会看到 Key。',
      ),
      h('div', { class: 'row-2' }, field('API Key', keyInput)),
      h('div', { class: 'btn-row', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' } }, show, remember),
      h(
        'div',
        { class: 'btn-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
        h(
          'button',
          {
            class: 'btn pri',
            type: 'button',
            onclick: () => app.actions.saveToken(keyInput.value, { remember: app.state.settings.rememberKey }),
          },
          '保存 Key',
        ),
        h(
          'button',
          {
            class: 'btn ghost',
            type: 'button',
            onclick: () => {
              keyInput.value = '';
              app.actions.saveToken('', { remember: true });
            },
          },
          '清除',
        ),
        h('span', { class: token ? 'ok-text' : 'muted' }, token ? `已保存 ${maskToken(token)}` : '尚未填写'),
      ),
    ]);
  }

  function buildEndpointBlock() {
    const { settings } = app.state;

    const apiInput = h('input', {
      type: 'text',
      value: settings.apiBaseUrl,
      placeholder: DEFAULT_BASE_URL,
      spellcheck: 'false',
    });
    const proxyInput = h('input', {
      type: 'text',
      value: settings.proxyUrl,
      placeholder: 'https://your-proxy.example/?url={url}（留空 = 直连）',
      spellcheck: 'false',
    });

    const previewLine = h('div', { class: 'mono break' }, '');
    const previewNote = h('div', { class: 'hint' });
    const warnLine = h('div', { class: 'warn-text' });

    function refreshPreview() {
      const result = endpointPreview(apiInput.value, proxyInput.value);
      if (result.error) {
        previewLine.textContent = `解析失败：${result.error}`;
        previewNote.textContent = '';
        warnLine.textContent = '';
        return;
      }
      previewLine.textContent = `GET ${result.proxied}`;
      const parts = [];
      if (result.info.mode === 'direct') parts.push('直连');
      if (result.info.mode === 'template') parts.push('代理（{url} 模板）');
      if (result.info.mode === 'prefix') parts.push('代理（路径前缀）');
      if (!result.info.official) parts.push('非官方端点');
      previewNote.textContent = parts.join(' · ');

      const warnings = [];
      if (isLocalBaseUrl(result.info.base)) {
        warnings.push('这是本机地址：如果指向 tools/serve.mjs 的 mock，生成的是测试色块，不是 NovelAI 真图。');
      } else if (!result.info.official) {
        warnings.push('Key 与 prompt 会发送到这个端点，请确认你信任它。');
      }
      if (result.info.viaProxy) warnings.push('代理会看到你的 Key 与 prompt。');
      warnLine.textContent = warnings.join(' ');
    }

    apiInput.addEventListener('input', refreshPreview);
    proxyInput.addEventListener('input', refreshPreview);
    refreshPreview();

    const apply = () => {
      try {
        app.actions.saveSettings({
          apiBaseUrl: apiInput.value.trim(),
          proxyUrl: proxyInput.value.trim(),
        });
        refreshPreview();
      } catch (error) {
        app.actions.setNotice({ type: 'error', text: `地址不合法：${error.message}` });
      }
    };

    const connection = app.state.connection;
    const connectionCard = h('div', { class: 'connection-card' });
    if (isLocalBaseUrl(app.state.settings?.apiBaseUrl)) {
      connectionCard.appendChild(h('div', { class: 'big warn-text' }, '当前连接的是本地 mock'));
      connectionCard.appendChild(
        h('div', { class: 'hint' }, 'mock 返回的 Opus / Anlas 是假的，出图是测试色块。把基地址改回 https://image.novelai.net 再测试连接。'),
      );
    }
    if (!connection) {
      connectionCard.appendChild(h('div', { class: 'muted' }, '还没有测试过连接。'));
    } else if (connection.error) {
      connectionCard.appendChild(h('div', { class: 'big error-text' }, '连接失败'));
      connectionCard.appendChild(h('div', { class: 'break' }, connection.error.message));
      if (connection.error.correlationId) {
        connectionCard.appendChild(h('div', { class: 'mono' }, `correlation id: ${connection.error.correlationId}`));
      }
    } else {
      connectionCard.appendChild(
        h('div', { class: 'big' }, `${connection.tierLabel}${connection.active ? '' : '（未激活）'}`),
      );
      const rows = [
        ['到期', connection.expiresAt ? formatDate(connection.expiresAt * 1000) : '—'],
        ['Anlas', connection.anlas === null || connection.anlas === undefined ? '—' : String(connection.anlas)],
        ['Opus 额度', connection.usagePercent === null ? '—' : `${connection.usagePercent}%`],
        ['请求地址', connection.url],
        ['correlation id', connection.correlationId],
      ];
      for (const [key, value] of rows) {
        connectionCard.appendChild(h('div', { class: 'mono break' }, `${key}：${value ?? '—'}`));
      }
    }

    return block('端点与代理', [
      h(
        'p',
        { class: 'hint' },
        '两个地址分开：基地址决定请求发往哪里（官方 / 第三方 / 自建 / mock）；代理决定是否再套一层跨域转发。连接测试与出图走同一条解析路径。',
      ),
      field('API 基地址', apiInput, '默认 https://image.novelai.net。第三方 NAI 兼容服务填它的根地址。'),
      field(
        '跨域代理（可选）',
        proxyInput,
        '支持 https://proxy.example/?url={url}（自动编码）或 https://proxy.example/nai（路径前缀）。',
      ),
      h(
        'div',
        { class: 'connection-card' },
        h('div', { class: 'field-label' }, '当前生效的请求'),
        previewLine,
        previewNote,
      ),
      warnLine,
      h(
        'div',
        { class: 'btn-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h(
          'button',
          {
            class: 'btn pri',
            type: 'button',
            onclick: () => {
              apply();
              app.actions.testConnection();
            },
          },
          '保存并测试连接',
        ),
        h(
          'button',
          {
            class: 'btn ghost',
            type: 'button',
            onclick: () => {
              apiInput.value = DEFAULT_BASE_URL;
              proxyInput.value = '';
              apply();
            },
          },
          '恢复官方直连',
        ),
      ),
      connectionCard,
    ]);
  }

  function buildRiskBlock() {
    return block('自动队列风险确认', [
      h(
        'p',
        { class: 'hint' },
        app.state.autoConfirmed
          ? '已确认：这台浏览器会跳过首次开工前的风险弹窗。自动队列仍可随时暂停/停止，手动推进模式始终可用。'
          : '尚未确认：第一批自动队列启动前会弹一次确认。',
      ),
      h(
        'div',
        { class: 'btn-row' },
        h(
          'button',
          {
            class: 'btn ghost',
            type: 'button',
            onclick: () => app.actions.setAutoConfirmed(false),
          },
          '重置确认状态',
        ),
      ),
    ]);
  }

  function buildDataBlock() {
    const totalBytes = app.state.results.reduce((sum, item) => sum + (item.size ?? item.blob?.size ?? 0), 0);
    return block('本地数据', [
      h(
        'p',
        { class: 'hint' },
        `结果图 ${app.state.results.length} 条 / ${formatBytes(totalBytes)}。上限 100 条与 250 MB，超出后自动淘汰最旧的图；批次与任务记录保留。`,
      ),
      h(
        'div',
        { class: 'btn-row' },
        h(
          'button',
          { class: 'btn danger', type: 'button', onclick: () => app.actions.clearHistory() },
          '清空结果图',
        ),
        h(
          'button',
          { class: 'btn ghost', type: 'button', onclick: () => app.actions.reloadLibrary() },
          '重新读取本地库',
        ),
      ),
    ]);
  }

  function render() {
    clear(root);
    const inner = h(
      'div',
      { class: 'settings-inner' },
      buildKeyBlock(),
      buildEndpointBlock(),
      buildRiskBlock(),
      buildDataBlock(),
      renderDisclaimerPanel(),
    );
    root.appendChild(inner);
  }

  return { el: root, render };
}
