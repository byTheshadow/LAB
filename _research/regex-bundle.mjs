import { readFile } from 'node:fs/promises';
const file = process.argv[2];
const pattern = new RegExp(process.argv[3], 'g');
const text = await readFile('_nai_research/chunks/' + file, 'utf8');
let m;
let count = 0;
while ((m = pattern.exec(text)) && count < 10) {
  const start = Math.max(0, m.index - 300);
  console.log(`\n@${m.index}\n` + text.slice(start, m.index + 700));
  count++;
}
