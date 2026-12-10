import { readFileSync } from 'node:fs';

const text = readFileSync('_research/chunks/2jsebfb8x0c0y.js', 'utf8');

// 每个 case 标签后紧跟的能力对象里找 hasFurryMode
const re = /case\s*"([a-z0-9-]+)"((?:\s*:\s*case\s*"[a-z0-9-]+")*)\s*:\s*(?:case\s*"[a-z0-9-]+"\s*:\s*)*return\s*\{([^}]*)\}/g;

let match;
const rows = new Map();
while ((match = re.exec(text))) {
  const [, first, more, body] = match;
  const ids = [first, ...(more.match(/"([a-z0-9-]+)"/g) ?? []).map((s) => s.replace(/"/g, ''))];
  const furry = /hasFurryMode:!0/.test(body) ? true : /hasFurryMode:!1/.test(body) ? false : null;
  if (furry === null) continue;
  for (const id of ids) rows.set(id, furry);
}

for (const id of [
  'nai-diffusion-5-full',
  'nai-diffusion-5-full-medium',
  'nai-diffusion-5-curated',
  'nai-diffusion-4-5-full',
  'nai-diffusion-4-5-curated',
  'nai-diffusion-4-full',
  'nai-diffusion-4-curated-preview',
  'nai-diffusion-3',
  'nai-diffusion-furry-3',
]) {
  console.log(id.padEnd(36), rows.get(id) === undefined ? '（未匹配）' : rows.get(id));
}
