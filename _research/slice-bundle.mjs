import { readFile } from 'node:fs/promises';
const [file, startStr, endStr] = process.argv.slice(2);
const text = await readFile('_nai_research/chunks/' + file, 'utf8');
const start = Number(startStr);
const end = Number(endStr);
console.log(text.slice(start, end));
