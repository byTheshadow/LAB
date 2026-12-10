import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, decodeAll } from '../js/api/msgpack.js';

/** 手工拼接字节，不依赖任何第三方 encoder */
function bytes(...parts) {
  return Uint8Array.from(parts.flat(Infinity));
}

function assertTruncated(fn) {
  assert.throws(fn, (err) => err instanceof RangeError && err.message.includes('msgpack: truncated'));
}

function assertUnsupported(fn) {
  assert.throws(fn, (err) => err instanceof Error && err.message.includes('msgpack: unsupported'));
}

test('fixint：正负 fixint', () => {
  assert.equal(decode(bytes(0x00)), 0);
  assert.equal(decode(bytes(0x7f)), 127);
  assert.equal(decode(bytes(0xe0)), -32);
  assert.equal(decode(bytes(0xff)), -1);
});

test('nil / false / true', () => {
  assert.equal(decode(bytes(0xc0)), null);
  assert.equal(decode(bytes(0xc2)), false);
  assert.equal(decode(bytes(0xc3)), true);
});

test('fixstr / str8 / str16 / str32', () => {
  assert.equal(decode(bytes(0xa2, 0x68, 0x69)), 'hi');
  assert.equal(decode(bytes(0xd9, 0x05, 0x68, 0x65, 0x6c, 0x6c, 0x6f)), 'hello');
  assert.equal(decode(bytes(0xda, 0x00, 0x02, 0x6f, 0x6b)), 'ok');
  assert.equal(decode(bytes(0xdb, 0x00, 0x00, 0x00, 0x02, 0x6f, 0x6b)), 'ok');
});

test('多字节 UTF-8 字符串', () => {
  // "画师" => E7 94 BB E5 B8 88（6 字节）
  const huaShi = [0xe7, 0x94, 0xbb, 0xe5, 0xb8, 0x88];
  assert.equal(decode(bytes(0xa6, huaShi)), '画师');
  assert.equal(decode(bytes(0xd9, 0x06, huaShi)), '画师');
});

test('fixarray / array16 / array32', () => {
  assert.deepEqual(decode(bytes(0x93, 0x01, 0x02, 0x03)), [1, 2, 3]);
  assert.deepEqual(decode(bytes(0xdc, 0x00, 0x02, 0x01, 0x02)), [1, 2]);
  assert.deepEqual(decode(bytes(0xdd, 0x00, 0x00, 0x00, 0x01, 0x2a)), [42]);
});

test('fixmap / map16 / map32 与重复 key 覆盖', () => {
  assert.deepEqual(decode(bytes(0x81, 0xa1, 0x61, 0x01)), { a: 1 });
  assert.deepEqual(
    decode(bytes(0xde, 0x00, 0x02, 0xa1, 0x61, 0x01, 0xa1, 0x62, 0x02)),
    { a: 1, b: 2 },
  );
  assert.deepEqual(decode(bytes(0xdf, 0x00, 0x00, 0x00, 0x01, 0xa1, 0x61, 0x07)), { a: 7 });
  // 重复 key：后者覆盖前者
  assert.deepEqual(decode(bytes(0x82, 0xa1, 0x61, 0x01, 0xa1, 0x61, 0x02)), { a: 2 });
});

test('嵌套 map / array', () => {
  // { a: [1, { b: "画师" }], c: true }
  const data = bytes(
    0x82,
    0xa1, 0x61, 0x92,
    0x01,
    0x81, 0xa1, 0x62, 0xa6, 0xe7, 0x94, 0xbb, 0xe5, 0xb8, 0x88,
    0xa1, 0x63, 0xc3,
  );
  assert.deepEqual(decode(data), { a: [1, { b: '画师' }], c: true });
});

test('bin8 / bin16 / bin32 内容逐字节相等', () => {
  const b8 = decode(bytes(0xc4, 0x03, 0x00, 0x7f, 0xff));
  assert.ok(b8 instanceof Uint8Array);
  assert.deepEqual(Array.from(b8), [0x00, 0x7f, 0xff]);

  const b16 = decode(bytes(0xc5, 0x00, 0x04, 0xde, 0xad, 0xbe, 0xef));
  assert.ok(b16 instanceof Uint8Array);
  assert.deepEqual(Array.from(b16), [0xde, 0xad, 0xbe, 0xef]);

  const b32 = decode(bytes(0xc6, 0x00, 0x00, 0x00, 0x02, 0xca, 0xfe));
  assert.deepEqual(Array.from(b32), [0xca, 0xfe]);
});

test('float32 / float64', () => {
  assert.equal(decode(bytes(0xca, 0x3f, 0xc0, 0x00, 0x00)), 1.5);
  assert.equal(decode(bytes(0xcb, 0x40, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00)), 2.5);
  assert.equal(decode(bytes(0xcb, 0xc0, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00)), -2.5);
});

test('uint8/16/32/64 与 int8/16/32/64', () => {
  assert.equal(decode(bytes(0xcc, 0xff)), 255);
  assert.equal(decode(bytes(0xcd, 0x01, 0x00)), 256);
  assert.equal(decode(bytes(0xce, 0x00, 0x01, 0x00, 0x00)), 65536);

  // uint64：2^40，安全范围内返回 Number
  assert.equal(decode(bytes(0xcf, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00)), 2 ** 40);
  // uint64：Number.MAX_SAFE_INTEGER（0x001FFFFFFFFFFFFF）仍是 Number
  assert.equal(
    decode(bytes(0xcf, 0x00, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)),
    Number.MAX_SAFE_INTEGER,
  );
  // uint64：超出安全范围返回 BigInt
  const bigUint = decode(bytes(0xcf, 0x00, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00));
  assert.equal(typeof bigUint, 'bigint');
  assert.equal(bigUint, 9007199254740992n);

  assert.equal(decode(bytes(0xd0, 0x80)), -128);
  assert.equal(decode(bytes(0xd1, 0x80, 0x00)), -32768);
  assert.equal(decode(bytes(0xd2, 0x80, 0x00, 0x00, 0x00)), -2147483648);
  // int64：-2，安全范围内返回 Number
  assert.equal(decode(bytes(0xd3, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe)), -2);
  // int64：-2^53（0xFFE0000000000000），超出安全范围返回 BigInt
  const bigInt = decode(bytes(0xd3, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00));
  assert.equal(typeof bigInt, 'bigint');
  assert.equal(bigInt, -9007199254740992n);
});

test('decode 只解一个值，忽略尾部多余字节', () => {
  assert.equal(decode(bytes(0x01, 0xff, 0xff)), 1);
  assert.deepEqual(decode(bytes(0x92, 0x01, 0x02, 0x03, 0x04)), [1, 2]);
});

test('接受 ArrayBuffer 输入', () => {
  const buffer = bytes(0x92, 0x01, 0x02).buffer;
  assert.deepEqual(decode(buffer), [1, 2]);
  assert.deepEqual(decodeAll(buffer), [[1, 2]]);
});

test('decodeAll 连续解码与空输入', () => {
  assert.deepEqual(decodeAll(new Uint8Array(0)), []);
  const stream = bytes(0x01, 0xa2, 0x68, 0x69, 0xc3, 0x92, 0x01, 0x02);
  assert.deepEqual(decodeAll(stream), [1, 'hi', true, [1, 2]]);
});

test('截断输入抛 RangeError', () => {
  assertTruncated(() => decode(new Uint8Array(0)));
  assertTruncated(() => decode(bytes(0xa3, 0x61))); // fixstr 声明 3 字节，只有 1 字节
  assertTruncated(() => decode(bytes(0xcd, 0x01))); // uint16 缺 1 字节
  assertTruncated(() => decode(bytes(0xcf, 0x00, 0x00, 0x00, 0x00))); // uint64 缺字节
  assertTruncated(() => decode(bytes(0xc5, 0x00, 0x04, 0xde, 0xad))); // bin16 内容不足
  assertTruncated(() => decode(bytes(0x92, 0x01))); // fixarray 少一个元素
  assertTruncated(() => decode(bytes(0xd9))); // str8 连长度字节都没有
  assertTruncated(() => decode(bytes(0xdb, 0x00, 0x00, 0x00))); // str32 长度字段残缺
  assertTruncated(() => decodeAll(bytes(0x01, 0xcd))); // 流尾部残缺
});

test('未支持类型抛 unsupported', () => {
  for (const code of [0xc1, 0xc7, 0xc8, 0xc9, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8]) {
    assertUnsupported(() => decode(bytes(code)));
  }
});
