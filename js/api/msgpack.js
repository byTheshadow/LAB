/**
 * 极简 MessagePack 解码器（原生 ESM，零依赖）。
 *
 * 覆盖 NovelAI 响应/请求所需的常规类型：nil、布尔、整数、浮点、
 * 字符串、二进制、数组、映射。ext 系列（时间戳等）不支持。
 */

const UTF8 = new TextDecoder('utf-8');

// 64 位整数在安全范围内返回 Number，否则保留 BigInt
const MAX_SAFE = 9007199254740991n;
const MIN_SAFE = -9007199254740991n;

function from64(v) {
  return v >= MIN_SAFE && v <= MAX_SAFE ? Number(v) : v;
}

/**
 * 把 Uint8Array / ArrayBuffer（以及其他 TypedArray 视图）统一成 Uint8Array。
 */
function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('msgpack: input must be Uint8Array or ArrayBuffer');
}

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.len = bytes.byteLength;
    this.pos = 0;
  }

  /** 剩余字节不足时抛 RangeError（调用方按帧切分，帧内截断即错误） */
  need(n) {
    if (this.pos + n > this.len) {
      throw new RangeError(
        `msgpack: truncated at offset ${this.pos}: need ${n} byte(s), only ${this.len - this.pos} left`,
      );
    }
  }

  u8() { this.need(1); return this.bytes[this.pos++]; }
  i8() { this.need(1); return this.view.getInt8(this.pos++); }
  u16() { this.need(2); const v = this.view.getUint16(this.pos); this.pos += 2; return v; }
  i16() { this.need(2); const v = this.view.getInt16(this.pos); this.pos += 2; return v; }
  u32() { this.need(4); const v = this.view.getUint32(this.pos); this.pos += 4; return v; }
  i32() { this.need(4); const v = this.view.getInt32(this.pos); this.pos += 4; return v; }
  u64() { this.need(8); const v = this.view.getBigUint64(this.pos); this.pos += 8; return v; }
  i64() { this.need(8); const v = this.view.getBigInt64(this.pos); this.pos += 8; return v; }
  f32() { this.need(4); const v = this.view.getFloat32(this.pos); this.pos += 4; return v; }
  f64() { this.need(8); const v = this.view.getFloat64(this.pos); this.pos += 8; return v; }

  /** UTF-8 解码：整段交给 TextDecoder，避免逐字节拼字符串 */
  str(n) {
    this.need(n);
    const s = UTF8.decode(this.bytes.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }

  /** 二进制返回 Uint8Array 视图（零拷贝，调用方不要复用底层 buffer） */
  bin(n) {
    this.need(n);
    const b = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }

  array(n) {
    this.need(n); // 元素至少 1 字节，先挡住超大长度
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = this.value();
    return out;
  }

  map(n) {
    this.need(n * 2); // 每个键值对至少 2 字节
    const out = {};
    for (let i = 0; i < n; i++) {
      const key = this.value();
      // 常规场景 key 是字符串；对象属性语义会原样保留字符串键
      out[key] = this.value();
    }
    return out;
  }

  value() {
    const b = this.u8();

    if (b <= 0x7f) return b; // 正 fixint
    if (b >= 0xe0) return b - 0x100; // 负 fixint
    if (b >= 0xa0 && b <= 0xbf) return this.str(b & 0x1f); // fixstr
    if (b >= 0x90 && b <= 0x9f) return this.array(b & 0x0f); // fixarray
    if (b >= 0x80 && b <= 0x8f) return this.map(b & 0x0f); // fixmap

    switch (b) {
      case 0xc0: return null;
      case 0xc1: throw new Error('msgpack: unsupported type 0xc1');
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return this.bin(this.u8()); // bin8
      case 0xc5: return this.bin(this.u16()); // bin16
      case 0xc6: return this.bin(this.u32()); // bin32
      case 0xca: return this.f32(); // float32
      case 0xcb: return this.f64(); // float64
      case 0xcc: return this.u8(); // uint8
      case 0xcd: return this.u16(); // uint16
      case 0xce: return this.u32(); // uint32
      case 0xcf: return from64(this.u64()); // uint64
      case 0xd0: return this.i8(); // int8
      case 0xd1: return this.i16(); // int16
      case 0xd2: return this.i32(); // int32
      case 0xd3: return from64(this.i64()); // int64
      case 0xd9: return this.str(this.u8()); // str8
      case 0xda: return this.str(this.u16()); // str16
      case 0xdb: return this.str(this.u32()); // str32
      case 0xdc: return this.array(this.u16()); // array16
      case 0xdd: return this.array(this.u32()); // array32
      case 0xde: return this.map(this.u16()); // map16
      case 0xdf: return this.map(this.u32()); // map32
      default:
        // 0xc7-0xc9 ext8/16/32、0xd4-0xd8 fixext1-16
        throw new Error(`msgpack: unsupported type 0x${b.toString(16).padStart(2, '0')}`);
    }
  }
}

/**
 * 从偏移 0 解码恰好一个值，尾部多余字节忽略。
 * @param {Uint8Array|ArrayBuffer} input
 */
export function decode(input) {
  return new Reader(toBytes(input)).value();
}

/**
 * 连续解码到输入末尾，返回所有值组成的数组；空输入返回 []。
 * @param {Uint8Array|ArrayBuffer} input
 */
export function decodeAll(input) {
  const bytes = toBytes(input);
  const reader = new Reader(bytes);
  const out = [];
  while (reader.pos < bytes.byteLength) out.push(reader.value());
  return out;
}
