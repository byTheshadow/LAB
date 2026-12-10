/**
 * 在官方 bundle 片段里按正则找上下文，输出窗口。
 *
 * 用法：node _research/probe-bundle.mjs <chunk-file|all> <regex> [窗口前后字节数] [最多命中数]
 * 与 regex-bundle.mjs 的区别：可以一次扫全部 chunk、可调窗口、给文件名与偏移，便于回查。
 */

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const DIR = '_research/chunks';
const [target = 'all', pattern, padRaw, limitRaw] = process.argv.slice(2);
if (!pattern) {
  console.error('用法：node _research/probe-bundle.mjs <all|文件名> <正则> [pad=240] [limit=8]');
  process.exit(1);
}
const pad = Number(padRaw ?? 240);
const limit = Number(limitRaw ?? 8);
const re = new RegExp(pattern, 'g');

const files = target === 'all'
  ? (await readdir(DIR)).filter((name) => name.endsWith('.js'))
  : [target];

let total = 0;
for (const file of files) {
  const text = await readFile(join(DIR, file), 'utf8');
  let m;
  let shown = 0;
  re.lastIndex = 0;
  while ((m = re.exec(text))) {
    total += 1;
    if (shown < limit) {
      const start = Math.max(0, m.index - pad);
      const end = Math.min(text.length, m.index + m[0].length + pad);
      console.log(`\n--- ${file} @${m.index}  ${JSON.stringify(m[0])}\n${text.slice(start, end)}`);
      shown += 1;
    }
    if (m[0].length === 0) re.lastIndex += 1;
  }
  if (shown > 0) console.log(`\n[${file}] 共 ${shown >= limit ? `≥${shown}` : shown} 处命中，显示 ${shown} 处`);
}
console.log(`\n总命中：${total}`);
