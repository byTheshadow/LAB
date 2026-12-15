/**
 * 库的 JSON 导入 / 导出（2026-12-15）。
 *
 * 只测纯函数 + 注入假 db 的 importLibraryData；
 * 真实按钮与下载在浏览器里人工走一遍（启动包 §9.3 第 30 条）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIBRARY_TYPES,
  LIBRARY_TYPE_LABELS,
  buildLibraryExport,
  emptyLibraryPayload,
  importLibraryData,
  libraryExportFileName,
  libraryItemKey,
  mergeLibraryType,
  normalizeLibraryItem,
  parseLibraryPayload,
  serializeLibraryExport,
} from '../js/data/library-transfer.js';

function sampleLibrary() {
  return {
    artists: [
      {
        id: 'art_1',
        name: 'A 风格',
        text: 'artist:a, 1.1::artist:b::',
        notes: '备注',
        tags: ['tag1'],
        createdAt: 1000,
        updatedAt: 2000,
        lastUsedAt: 3000,
        useCount: 2,
      },
    ],
    characters: [
      {
        id: 'chr_1',
        name: '凛',
        bodyTags: ['1girl', 'red eyes'],
        defaultNegative: 'bad hands',
        notes: '',
        createdAt: 1000,
        updatedAt: 2000,
      },
    ],
    wardrobes: [
      {
        id: 'wrd_1',
        name: '校服',
        gender: 'female',
        tags: ['school uniform'],
        notes: '',
        createdAt: 1000,
        updatedAt: 2000,
      },
    ],
    fragments: [
      {
        id: 'frg_1',
        name: '微笑',
        tags: ['smile'],
        notes: '',
        createdAt: 1000,
        updatedAt: 2000,
      },
    ],
  };
}

function fakeDb(initial = {}) {
  const data = {};
  for (const type of LIBRARY_TYPES) data[type] = (initial[type] ?? []).map((item) => ({ ...item }));
  const writes = [];
  return {
    data,
    writes,
    list: async (storeName) => data[storeName].map((item) => ({ ...item })),
    putMany: async (storeName, items) => {
      writes.push({ storeName, count: items.length });
      for (const item of items) {
        const index = data[storeName].findIndex((existing) => existing.id === item.id);
        if (index >= 0) data[storeName][index] = { ...item };
        else data[storeName].push({ ...item });
      }
    },
  };
}

let idCounter = 0;
function fakeId(prefix) {
  idCounter += 1;
  return `${prefix}_new${idCounter}`;
}

test('LIBRARY_TYPES / LABELS：覆盖画师串、角色、衣柜、固定标签', () => {
  assert.deepEqual(LIBRARY_TYPES, ['artists', 'characters', 'wardrobes', 'fragments']);
  assert.deepEqual(LIBRARY_TYPE_LABELS, {
    artists: '画师串',
    characters: '角色',
    wardrobes: '衣柜',
    fragments: '固定标签',
  });
});

test('emptyLibraryPayload：每次返回新的空数组，互不影响', () => {
  const a = emptyLibraryPayload();
  const b = emptyLibraryPayload();
  assert.deepEqual(a, { artists: [], characters: [], wardrobes: [], fragments: [] });
  a.artists.push({ id: 'x' });
  assert.deepEqual(b.artists, []);
  assert.notEqual(a.artists, b.artists);
});

test('buildLibraryExport：带元信息、四类库都在、深拷贝不改原库', () => {
  const library = sampleLibrary();
  const out = buildLibraryExport(library, { now: Date.UTC(2026, 11, 15, 2, 47) });

  assert.equal(out.app, '绘境实验室');
  assert.equal(out.kind, 'library');
  assert.equal(out.version, 1);
  assert.equal(out.exportedAt, '2026-12-15T02:47:00.000Z');
  assert.deepEqual(out.artists, library.artists);
  assert.equal(out.characters.length, 1);
  assert.equal(out.wardrobes.length, 1);
  assert.equal(out.fragments.length, 1);

  out.artists[0].tags.push('changed');
  assert.deepEqual(library.artists[0].tags, ['tag1'], '导出结果不能牵动原库');
});

test('buildLibraryExport：缺类别 / 非数组 / 脏条目按空处理', () => {
  const out = buildLibraryExport({ artists: 'nope', characters: null, fragments: [null, 'x', { id: 'f1', name: '好' }] });
  assert.deepEqual(out.artists, []);
  assert.deepEqual(out.characters, []);
  assert.deepEqual(out.wardrobes, []);
  assert.equal(out.fragments.length, 1);
  assert.equal(out.fragments[0].name, '好');
});

test('serializeLibraryExport：可被 JSON.parse 还原，且是缩进格式', () => {
  const library = sampleLibrary();
  const now = 1234567890;
  const text = serializeLibraryExport(library, { now });
  const parsed = JSON.parse(text);
  assert.deepEqual(parsed, buildLibraryExport(library, { now }));
  assert.ok(text.includes('\n  '), '应带缩进，方便人工查看');
});

test('parseLibraryPayload：完整导出对象按四类拆开，数组是新副本', () => {
  const library = sampleLibrary();
  const payload = parseLibraryPayload(library);
  assert.deepEqual(payload.artists, library.artists);
  assert.notEqual(payload.artists, library.artists, '应复制数组');
  assert.equal(payload.characters.length, 1);
  assert.equal(payload.wardrobes.length, 1);
  assert.equal(payload.fragments.length, 1);
});

test('parseLibraryPayload：裸数组按当前页签 fallbackType 归档', () => {
  const array = [{ name: 'x' }];
  assert.deepEqual(parseLibraryPayload(array, { fallbackType: 'characters' }).characters, array);
  assert.deepEqual(parseLibraryPayload(array, { fallbackType: 'artists' }).artists, array);
  assert.deepEqual(parseLibraryPayload(array, { fallbackType: 'wardrobes' }).wardrobes, array);
  assert.deepEqual(parseLibraryPayload(array, { fallbackType: 'fragments' }).fragments, array);
  assert.deepEqual(parseLibraryPayload(array, { fallbackType: 'unknown' }), emptyLibraryPayload());
});

test('parseLibraryPayload：兼容旧 { artists, wardrobes } 与未知字段', () => {
  const payload = parseLibraryPayload({
    artists: [{ name: 'a' }],
    wardrobes: [{ name: 'w' }],
    characters: '不是数组',
    junk: [1, 2],
  });
  assert.equal(payload.artists.length, 1);
  assert.equal(payload.wardrobes.length, 1);
  assert.deepEqual(payload.characters, []);
  assert.deepEqual(payload.fragments, []);
});

test('parseLibraryPayload：坏输入返回空四类，不抛异常', () => {
  for (const bad of [null, undefined, 'text', 42, true, { artists: null }]) {
    assert.deepEqual(parseLibraryPayload(bad), emptyLibraryPayload());
  }
});

test('normalizeLibraryItem：画师串缺名称时取正文前 24 字，标签去重', () => {
  const item = normalizeLibraryItem('artists', {
    text: '  artist:x, artist:y  ',
    tags: ['a', 'a', ' b '],
  }, { now: 500 });
  assert.equal(item.name, 'artist:x, artist:y');
  assert.equal(item.text, 'artist:x, artist:y');
  assert.deepEqual(item.tags, ['a', 'b']);
  assert.equal(item.notes, '');
  assert.equal(item.createdAt, 500);
  assert.equal(item.updatedAt, 500);
  assert.equal(item.lastUsedAt, null);
  assert.equal(item.useCount, 0);
  assert.equal(item.id, undefined);
});

test('normalizeLibraryItem：角色 / 衣柜 / 固定标签字段与默认值', () => {
  const character = normalizeLibraryItem('characters', { bodyTags: '1girl, red eyes' });
  assert.equal(character.name, '未命名');
  assert.deepEqual(character.bodyTags, ['1girl', 'red eyes']);
  assert.equal(character.defaultNegative, '');

  const wardrobe = normalizeLibraryItem('wardrobes', { name: ' 校服 ', gender: '不存在的分类', tags: ['a'] });
  assert.equal(wardrobe.name, '校服');
  assert.equal(wardrobe.gender, 'unisex');
  assert.deepEqual(wardrobe.tags, ['a']);

  const fragment = normalizeLibraryItem('fragments', { name: '微笑', tags: ['smile'], notes: ' note ' });
  assert.equal(fragment.notes, 'note');
  assert.deepEqual(fragment.tags, ['smile']);
});

test('normalizeLibraryItem：坏条目返回 null，未知类型也返回 null', () => {
  for (const bad of [null, undefined, 'x', 42, [], true]) {
    assert.equal(normalizeLibraryItem('artists', bad), null);
  }
  assert.equal(normalizeLibraryItem('unknown', { name: 'x' }), null);
});

test('libraryItemKey：忽略 id 与时间戳；内容或标签顺序变了就是不同 key', () => {
  const a = { id: 'a', name: 'n', text: 't', tags: ['x', 'y'], createdAt: 1, updatedAt: 2 };
  const b = { id: 'b', name: 'n', text: 't', tags: ['x', 'y'], createdAt: 99, updatedAt: 100 };
  assert.equal(libraryItemKey('artists', a), libraryItemKey('artists', b));

  const reordered = { ...a, tags: ['y', 'x'] };
  assert.notEqual(libraryItemKey('artists', a), libraryItemKey('artists', reordered));

  const changedText = { ...a, text: 't2' };
  assert.notEqual(libraryItemKey('artists', a), libraryItemKey('artists', changedText));

  assert.notEqual(
    libraryItemKey('wardrobes', { name: 'n', tags: ['x'] }),
    libraryItemKey('fragments', { name: 'n', tags: ['x'] }),
  );
  assert.equal(libraryItemKey('artists', null), '');
});

test('mergeLibraryType：新条目保留原 id；没有 id 的用 idFactory 生成', () => {
  const result = mergeLibraryType(
    'artists',
    [],
    [
      { id: 'art_keep', name: 'k', text: 't' },
      { name: 'no id', text: 't2' },
    ],
    { idFactory: fakeId, now: 100 },
  );
  assert.equal(result.added, 2);
  assert.equal(result.skipped, 0);
  assert.equal(result.invalid, 0);
  assert.equal(result.items[0].id, 'art_keep');
  assert.match(result.items[1].id, /^art_new\d+$/);
});

test('mergeLibraryType：id 已存在 → 跳过，不覆盖本地条目', () => {
  const existing = [{ id: 'art_1', name: '旧名', text: 'old' }];
  const before = JSON.stringify(existing);
  const result = mergeLibraryType('artists', existing, [{ id: 'art_1', name: '新名', text: 'new' }]);
  assert.equal(result.added, 0);
  assert.equal(result.skipped, 1);
  assert.equal(JSON.stringify(existing), before, 'existing 不能被改');
});

test('mergeLibraryType：同内容不同 id → 跳过；同一文件里的重复也只收一份', () => {
  const existing = [{ id: 'art_1', name: 'n', text: 't', tags: ['a'] }];
  const result = mergeLibraryType('artists', existing, [
    { id: 'art_other', name: 'n', text: 't', tags: ['a'] },
    { name: 'n', text: 't', tags: ['a'] },
    { name: '另一个', text: 't2' },
    { name: '另一个', text: 't2' },
  ]);
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 3);
  assert.equal(result.items[0].name, '另一个');
});

test('mergeLibraryType：坏条目计入 invalid，不影响其他条目', () => {
  const result = mergeLibraryType('wardrobes', [], [null, 'x', { name: 'w', tags: ['a'] }, 42]);
  assert.equal(result.added, 1);
  assert.equal(result.invalid, 3);
  assert.equal(result.skipped, 0);
});

test('mergeLibraryType：以 characters / wardrobes / fragments 的类型生成各自 id 前缀', () => {
  let n = 0;
  const idFactory = (prefix) => `${prefix}_${(n += 1)}`;
  assert.match(mergeLibraryType('characters', [], [{ name: 'c' }], { idFactory }).items[0].id, /^chr_/);
  assert.match(mergeLibraryType('wardrobes', [], [{ name: 'w' }], { idFactory }).items[0].id, /^wrd_/);
  assert.match(mergeLibraryType('fragments', [], [{ name: 'f' }], { idFactory }).items[0].id, /^frg_/);
});

test('importLibraryData：空库全量导入，四类各写一次', async () => {
  const db = fakeDb();
  const result = await importLibraryData(sampleLibrary(), { db, idFactory: fakeId, now: 999 });

  assert.equal(result.artists.added, 1);
  assert.equal(result.characters.added, 1);
  assert.equal(result.wardrobes.added, 1);
  assert.equal(result.fragments.added, 1);
  assert.equal(result.added, 4);
  assert.equal(result.skipped, 0);
  assert.equal(result.invalid, 0);
  assert.equal(db.writes.length, 4);
  assert.deepEqual(db.writes.map((w) => w.storeName).sort(), [
    'artists',
    'characters',
    'fragments',
    'wardrobes',
  ]);
  assert.equal(db.data.artists[0].id, 'art_1');
  assert.equal(db.data.characters[0].id, 'chr_1');
});

test('importLibraryData：同一份导出再导入一次 → 全部跳过，不再写库', async () => {
  const db = fakeDb();
  const library = sampleLibrary();
  await importLibraryData(library, { db, idFactory: fakeId, now: 999 });
  const writesAfterFirst = db.writes.length;

  const second = await importLibraryData(library, { db, idFactory: fakeId, now: 1000 });
  assert.equal(second.added, 0);
  assert.equal(second.skipped, 4);
  assert.equal(db.writes.length, writesAfterFirst, '没有新增就不该 putMany');
  assert.equal(db.data.artists.length, 1);
});

test('importLibraryData：已有同 id 或同内容时跳过，其余照常新增', async () => {
  const db = fakeDb({
    artists: [{ id: 'art_1', name: '本地改过的名字', text: 'changed' }],
  });
  const result = await importLibraryData(
    {
      artists: [
        { id: 'art_1', name: 'A 风格', text: 'artist:a' },
        { id: 'art_new', name: '本地改过的名字', text: 'changed' },
        { id: 'art_2', name: '第二条', text: 'artist:c' },
      ],
    },
    { db, idFactory: fakeId, now: 999 },
  );
  assert.equal(result.artists.added, 1);
  assert.equal(result.artists.skipped, 2);
  assert.equal(db.data.artists.length, 2);
  assert.equal(db.data.artists[0].name, '本地改过的名字', '已有条目不被覆盖');
  assert.equal(db.data.artists[1].name, '第二条');
});

test('importLibraryData：裸数组按 fallbackType 入库', async () => {
  const db = fakeDb();
  const result = await importLibraryData(
    [{ name: '表情', tags: ['smile'] }],
    { db, fallbackType: 'fragments', idFactory: fakeId, now: 999 },
  );
  assert.equal(result.fragments.added, 1);
  assert.equal(result.added, 1);
  assert.equal(db.data.fragments.length, 1);
  assert.equal(db.data.artists.length, 0);
});

test('importLibraryData：空 payload 不碰 db', async () => {
  const db = fakeDb();
  const result = await importLibraryData({}, { db });
  assert.equal(result.added, 0);
  assert.equal(result.skipped, 0);
  assert.equal(result.invalid, 0);
  assert.equal(db.writes.length, 0);
});

test('导出 → JSON → 导入 往返：四类条目、id 与时间戳都保留', async () => {
  const library = sampleLibrary();
  const text = serializeLibraryExport(library, { now: 123 });
  const parsed = JSON.parse(text);
  const db = fakeDb();
  const result = await importLibraryData(parsed, { db, idFactory: fakeId, now: 999 });

  assert.equal(result.added, 4);
  assert.deepEqual(db.data.artists, library.artists);
  assert.deepEqual(db.data.characters, library.characters);
  assert.deepEqual(db.data.wardrobes, library.wardrobes);
  assert.deepEqual(db.data.fragments, library.fragments);
});

test('libraryExportFileName：固定时间格式为 绘境-库-YYYYMMDD-HHmm.json', () => {
  assert.equal(
    libraryExportFileName(new Date(2026, 11, 15, 10, 47)),
    '绘境-库-20261215-1047.json',
  );
  assert.equal(
    libraryExportFileName(new Date(2026, 0, 5, 9, 3)),
    '绘境-库-20260105-0903.json',
  );
});
