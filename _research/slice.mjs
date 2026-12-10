import { readFileSync } from 'node:fs';

const [file, startRaw, endRaw] = process.argv.slice(2);
const text = readFileSync(`_research/chunks/${file}`, 'utf8');
const start = Number(startRaw);
const end = Number(endRaw);
console.log(text.slice(start, end));
