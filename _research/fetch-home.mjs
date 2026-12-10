const res = await fetch('https://novelai.net/', {
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
});
console.log('STATUS', res.status);
const text = await res.text();
console.log('LEN', text.length);
const matches = [...text.matchAll(/\/_next\/static\/[^"']+?\.js/g)].map((m) => m[0]);
console.log([...new Set(matches)].slice(0, 60).join('\n'));
