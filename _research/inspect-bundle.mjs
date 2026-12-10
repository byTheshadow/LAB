import { readFile, readdir } from 'node:fs/promises';

const files = await readdir('_nai_research/chunks');
const keywords = process.argv.slice(2);
for (const file of files) {
  const text = await readFile('_nai_research/chunks/' + file, 'utf8');
  for (const kw of keywords) {
    let idx = 0;
    let count = 0;
    while ((idx = text.indexOf(kw, idx)) !== -1 && count < 4) {
      const start = Math.max(0, idx - 500);
      const end = Math.min(text.length, idx + 700);
      console.log(`\n===== ${file} :: ${kw} @ ${idx} =====`);
      console.log(text.slice(start, end));
      idx += kw.length;
      count++;
    }
  }
}
