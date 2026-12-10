#!/usr/bin/env node
/**
 * 一次性取证脚本：这张 PNG 到底带不带 `stealth_pngcomp`（alpha LSB 水印）？
 *
 * 用法：
 *   node tools/probe-alpha-lsb.mjs <a.png> [b.png ...]
 *   node tools/probe-alpha-lsb.mjs --json <a.png>
 *
 * 只读：不写文件、不改图、不联网。复用 `js/image/png-alpha.js`，跟站内 PNG
 * 查看器用的是同一份算法。
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { detectStealthPngComp, STEALTH_MARKER } from '../js/image/png-alpha.js';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const paths = args.filter((arg) => arg !== '--json');

const COLOR_TYPES = { 0: '灰阶', 2: 'RGB', 3: '调色板', 4: '灰阶+alpha', 6: 'RGBA' };

async function probe(path) {
  const bytes = new Uint8Array(await readFile(path));
  return { path, ...(await detectStealthPngComp(bytes)) };
}

if (paths.length === 0) {
  console.error('用法：node tools/probe-alpha-lsb.mjs <a.png> [b.png ...]');
  process.exitCode = 2;
} else {
  const results = [];
  for (const path of paths) {
    try {
      results.push(await probe(path));
    } catch (error) {
      results.push({ path, error: error?.message ?? String(error) });
    }
  }

  if (asJson) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const result of results) {
      if (result.error) {
        console.log(`\n${basename(result.path)}`);
        console.log(`  ✗ 读不出来：${result.error}`);
        continue;
      }
      const verdict = result.present
        ? `⚠ 带 stealth_pngcomp（前瞻文本 "${result.text}"）`
        : '✓ 没有 stealth_pngcomp';
      console.log(`\n${basename(result.path)}`);
      console.log(`  尺寸      ${result.width} × ${result.height}`);
      console.log(`  颜色类型  ${COLOR_TYPES[result.colorType] ?? result.colorType}`);
      console.log(`  结论      ${verdict}`);
      if (!result.present) {
        console.log(`  依据      ${result.reason ?? `前 ${STEALTH_MARKER.length * 8} 个 alpha LSB 读出来是 "${result.text}"`}`);
      }
    }
    console.log('');
  }
}
